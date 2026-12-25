"""Local chesslab web server + Gemini tutor proxy."""
import json
import os
import re
import time
from collections import defaultdict, deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip()

# Simple per-IP sliding-window rate limiter (20 tutor requests / 60s)
RATE_LIMIT_MAX = 20
RATE_LIMIT_WINDOW = 60
_rate_buckets = defaultdict(deque)


def _check_rate_limit(client_ip):
    now = time.time()
    q = _rate_buckets[client_ip]
    while q and now - q[0] > RATE_LIMIT_WINDOW:
        q.popleft()
    if len(q) >= RATE_LIMIT_MAX:
        return False
    q.append(now)
    return True

ENGINE_DIR = ROOT / "assets" / "engine"
ENGINE_FILES = {
    "stockfish-19-lite-single.js": (
        "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.js",
        20_000,
    ),
    "stockfish-19-lite-single.wasm": (
        "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.wasm",
        1_000_000,
    ),
}

def ensure_stockfish_files():
    """Download the official Stockfish.js lite files on first launch."""
    ENGINE_DIR.mkdir(parents=True, exist_ok=True)
    missing = [name for name in ENGINE_FILES if not (ENGINE_DIR / name).is_file()]
    if not missing:
        print("Stockfish engine files: ready")
        return

    print("Stockfish engine files are missing. Downloading them from the official release...")
    for name in missing:
        url, minimum_size = ENGINE_FILES[name]
        target = ENGINE_DIR / name
        temporary = target.with_suffix(target.suffix + ".download")
        try:
            request = Request(url, headers={"User-Agent": "chesslab-local-setup/1.0"})
            with urlopen(request, timeout=90) as response, open(temporary, "wb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
            if temporary.stat().st_size < minimum_size:
                raise RuntimeError("download was smaller than expected")
            temporary.replace(target)
            print(f"  downloaded {name}")
        except Exception as error:
            try:
                temporary.unlink(missing_ok=True)
            except Exception:
                pass
            print(f"  could not download {name}: {error}")
            print("  check your internet connection, then restart chesslab")
            return
    print("Stockfish engine files: ready")


_TCN_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++="
_TCN_PROMO = "qnrbkp"


def decode_chesscom_tcn(move_list):
    """Decode Chess.com's TCN moveList string into a list of UCI move dicts."""
    moves = []
    files = "abcdefgh"
    s = str(move_list or "")
    for i in range(0, len(s) - 1, 2):
        o = _TCN_CHARS.find(s[i])
        p = _TCN_CHARS.find(s[i + 1])
        if o < 0 or p < 0:
            continue
        promo = None
        if p > 63:
            promo = _TCN_PROMO[(p - 64) // 3]
            p = o + (-8 if o < 16 else 8) + ((p - 1) % 3) - 1
        ff, fr = o % 8, o // 8
        tf, tr = p % 8, p // 8
        if not (0 <= ff <= 7 and 0 <= fr <= 7 and 0 <= tf <= 7 and 0 <= tr <= 7):
            continue
        mv = {"from": files[ff] + str(fr + 1), "to": files[tf] + str(tr + 1)}
        if promo:
            mv["promotion"] = promo
        moves.append(mv)
    return moves


def fetch_chesscom_problem_fen_via_playwright(page_url, user_code="w"):
    """Load a Chess.com problem page in headless Chromium to read the post-setup-move FEN.
    Returns a FEN string on success, or None if Playwright is unavailable or the page cannot be read."""
    try:
        from playwright.sync_api import sync_playwright
    except Exception:
        return None
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                context = browser.new_context(viewport={"width": 1280, "height": 900})
                page = context.new_page()
                page.goto(page_url, wait_until="domcontentloaded", timeout=25000)
                page.wait_for_selector(".piece", timeout=15000)
                # Wait briefly for Chess.com to animate the opponent's opening setup move
                page.wait_for_timeout(2400)
                pieces = page.evaluate("""() => {
                    const out = [];
                    const map = {wp:'P',wn:'N',wb:'B',wr:'R',wq:'Q',wk:'K',bp:'p',bn:'n',bb:'b',br:'r',bq:'q',bk:'k'};
                    document.querySelectorAll('wc-chess-board .piece, .board .piece').forEach(el => {
                        const cls = [...el.classList];
                        const pCode = cls.find(c => map[c]);
                        const sqCode = cls.find(c => /^square-\\d\\d$/.test(c));
                        if (!pCode || !sqCode) return;
                        const file = parseInt(sqCode[7], 10); // 1..8
                        const rank = parseInt(sqCode[8], 10); // 1..8
                        if (file >= 1 && file <= 8 && rank >= 1 && rank <= 8) {
                            out.push({ piece: map[pCode], file, rank });
                        }
                    });
                    return out;
                }""")
            finally:
                browser.close()
        if not pieces:
            return None
        board = [["" for _ in range(8)] for _ in range(8)]
        for item in pieces:
            board[8 - item["rank"]][item["file"] - 1] = item["piece"]
        rows = []
        for row in board:
            empty = 0
            r_str = ""
            for cell in row:
                if cell:
                    if empty:
                        r_str += str(empty)
                        empty = 0
                    r_str += cell
                else:
                    empty += 1
            if empty:
                r_str += str(empty)
            rows.append(r_str)
        placement = "/".join(rows)
        if "K" not in placement or "k" not in placement:
            return None
        turn = user_code if user_code in ("w", "b") else "w"
        return f"{placement} {turn} - - 0 1"
    except Exception as error:
        print(f"Playwright Chess.com puzzle fetch skipped: {error}")
        return None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_POST(self):
        if self.path == "/api/import-puzzle":
            self.handle_import_puzzle()
            return
        if self.path == "/api/import-game":
            self.handle_import_game()
            return
        if self.path == "/api/tutor":
            self.handle_tutor()
            return
        self.send_error(404)

    def handle_tutor(self):
        client_ip = self.client_address[0] if self.client_address else "local"
        if not _check_rate_limit(client_ip):
            self.send_json(429, {"error": "Rate limit reached. Please wait a moment.", "fallback": True})
            return
        if not GEMINI_API_KEY:
            self.send_json(503, {"error": "GEMINI_API_KEY is not set.", "fallback": True})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 40000:
                self.send_json(400, {"error": "Invalid request size."})
                return
            body = json.loads(self.rfile.read(length))
            message = str(body.get("message", "")).strip()[:3000]
            if not message:
                self.send_json(400, {"error": "A message is required."})
                return
            puzzle = body.get("puzzle") or {}
            history = body.get("history") or []
            current_fen = str(body.get("currentFen", "not supplied"))[:300]
            engine_analysis = str(body.get("engineAnalysis", "not available"))[:5000]
            board_summary = str(body.get("boardSummary", ""))[:1500]
            skill_level = str(body.get("skillLevel", "club")).lower()
            if skill_level not in ("beginner", "club", "advanced"):
                skill_level = "club"

            level_guidance = {
                "beginner": "Explain in warm, plain English with minimal jargon. Focus on piece safety, hanging pieces, checks, captures, and basic mates.",
                "club": "Balance clear strategic ideas with 1 short concrete SAN variation. Highlight tactical motifs (fork, pin, skewer, deflection, back rank).",
                "advanced": "Be sharp and concrete. Prioritize candidate moves, prophylaxis, concrete SAN lines, evaluations, and subtle positional imbalances.",
            }[skill_level]

            prior_hints = sum(
                1 for item in history
                if item.get("role") == "user" and any(w in str(item.get("content", "")).lower() for w in ("hint", "clue"))
            )

            system_prompt = (
                "You are chesslab's warm, conversational chess coach chatting across the board. Teach the idea first, never just dump a move list. "
                f"Student level: {skill_level.upper()}. {level_guidance} "
                "Treat CURRENT BOARD FEN as the single source of truth; the starting puzzle FEN is background context only. "
                "Use ONLY the supplied Stockfish analysis for your understanding — never invent tactics or threats. "
                "CRITICAL NO-NOTATION RULE: Do NOT use algebraic move notation (like Qh8+, Nxg6, Rf8, e4) when giving hints, discussing threats, or answering general questions. "
                "Instead, speak in natural chess terms: talk about specific pieces (your queen, the bishop, the back-rank rook), king safety, checking options, captures, pins, escape squares, and threats. "
                "Only show exact move notation if the user explicitly asks for the exact move or full solution. "
                "When a puzzle solution PGN is provided, keep it strictly secret unless the user explicitly asks for the solution. "
                f"PROGRESSIVE HINT RULE (user has asked for {prior_hints} hint(s) earlier in this chat): "
                "On Hint 1, name only the broad tactical theme or threat (zero piece names, zero notation). "
                "On Hint 2, point to the piece or area of the board that creates the threat or check — still NO algebraic notation. "
                "Keep replies warm and concise: 2–4 natural sentences (under ~90 words), no filler intros or robotic formatting."
            )

            contents = []
            for item in history[-10:]:
                role = item.get("role")
                content = str(item.get("content", "")).strip()[:3000]
                if role not in ("user", "assistant") or not content:
                    continue
                contents.append({
                    "role": "model" if role == "assistant" else "user",
                    "parts": [{"text": content}],
                })

            context_text = (
                f"Puzzle title: {str(puzzle.get('title', 'general analysis'))[:200]}\n"
                f"Starting puzzle FEN: {str(puzzle.get('fen', 'not supplied'))[:300]}\n"
                f"Solution PGN (keep secret unless explicitly asked): {str(puzzle.get('pgn', ''))[:3000]}\n"
                f"CURRENT BOARD FEN (AUTHORITATIVE): {current_fen}\n"
                f"Board facts:\n{board_summary or 'not available'}\n"
                f"Stockfish analysis (SAN):\n{engine_analysis}\n\n"
                f"User's question: {message}"
            )
            contents.append({"role": "user", "parts": [{"text": context_text}]})

            payload = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": contents,
                "generationConfig": {
                    "temperature": 0.35,
                    "maxOutputTokens": 240,
                },
            }
            api_url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
            req = Request(
                api_url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY,
                },
                method="POST",
            )
            with urlopen(req, timeout=30) as resp:
                result = json.loads(resp.read().decode("utf-8"))

            candidates = result.get("candidates") or []
            parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
            reply = "".join(str(p.get("text", "")) for p in parts).strip()
            if not reply:
                raise RuntimeError("Gemini returned an empty response.")
            self.send_json(200, {"reply": reply, "provider": "gemini"})
        except HTTPError as e:
            self.send_json(e.code, {"error": f"Gemini HTTP {e.code}.", "fallback": True})
        except (URLError, TimeoutError, ConnectionError) as e:
            reason = getattr(e, "reason", e)
            self.send_json(503, {"error": f"Could not reach Gemini: {str(reason)[:200]}", "fallback": True})
        except Exception as e:
            self.send_json(500, {"error": f"Tutor error: {str(e)[:300]}", "fallback": True})

    def handle_import_puzzle(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 8000:
                self.send_json(400, {"error": "Invalid request size."})
                return
            body = json.loads(self.rfile.read(length))
            raw_url = str(body.get("url", "")).strip()
            if not raw_url:
                self.send_json(400, {"error": "Please paste a puzzle link."})
                return
            parsed = urlparse(raw_url)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                self.send_json(400, {"error": "That link is not a valid URL."})
                return
            host = parsed.netloc.lower()
            path = parsed.path or ""

            if host.endswith("chess.com"):
                # Daily puzzle or random daily puzzle via Chess.com's public API
                if re.match(r"^/(?:puzzle|daily-chess-puzzle)(?:/|$)", path, re.I):
                    api_url = (
                        "https://api.chess.com/pub/puzzle/random"
                        if "random" in path.lower()
                        else "https://api.chess.com/pub/puzzle"
                    )
                    req = Request(api_url, headers={"User-Agent": "chesslab-local/1.0", "Accept": "application/json"})
                    with urlopen(req, timeout=20) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    if not data.get("fen"):
                        raise RuntimeError("Chess.com did not return a puzzle FEN.")
                    self.send_json(200, {
                        "source": "chess.com",
                        "title": data.get("title") or "Chess.com Daily Puzzle",
                        "fen": data.get("fen"),
                        "pgn": data.get("pgn") or "",
                        "url": data.get("url") or raw_url,
                    })
                    return

                # Individual Chess.com problem links: extract public embedded puzzle metadata from the page HTML
                pm = re.match(r"^/puzzles/problem/(\d+)", path, re.I)
                if pm:
                    prob_id = pm.group(1)
                    page_url = f"https://www.chess.com/puzzles/problem/{prob_id}"
                    req = Request(page_url, headers={"User-Agent": "chesslab-local/1.0"})
                    with urlopen(req, timeout=20) as resp:
                        html_text = resp.read().decode("utf-8", "replace")
                    jm = re.search(r"puzzle:\s*(\{.*?\})\s*[,\n]", html_text)
                    if not jm:
                        self.send_json(422, {
                            "error": (
                                f"Could not find puzzle data on Chess.com problem #{prob_id}. "
                                "Please paste its FEN (and optional PGN) below."
                            )
                        })
                        return
                    pdata = json.loads(jm.group(1))
                    initial_fen = str(pdata.get("initialFen") or "").replace("\\/", "/")
                    if not initial_fen:
                        raise RuntimeError("Chess.com puzzle page did not contain an initialFen.")
                    color_of_user = str(pdata.get("colorOfUser") or "").lower()
                    user_code = "b" if color_of_user == "black" else ("w" if color_of_user == "white" else "")
                    # Prefer headless browser capture so we get the exact board AFTER Chess.com's setup move
                    live_fen = fetch_chesscom_problem_fen_via_playwright(page_url, user_code or "w")
                    used_live = bool(live_fen)
                    if live_fen:
                        initial_fen = live_fen
                    elif user_code:
                        parts = initial_fen.split()
                        if len(parts) >= 2 and parts[1] in ("w", "b") and parts[1] != user_code:
                            parts[1] = user_code
                            initial_fen = " ".join(parts)
                    rating = pdata.get("rating")
                    title = f"Chess.com Puzzle #{prob_id}" + (f" (Rating {rating})" if rating else "")
                    self.send_json(200, {
                        "source": "chess.com-problem",
                        "title": title,
                        "fen": initial_fen,
                        "pgn": "",
                        "userColor": user_code,
                        "rating": rating,
                        "exactPosition": used_live,
                        "url": page_url,
                    })
                    return

                self.send_json(422, {
                    "error": (
                        "Unrecognized Chess.com puzzle link format. "
                        "Supported: chess.com/puzzle, chess.com/puzzles/problem/<id>, and Lichess links."
                    )
                })
                return

            if host.endswith("lichess.org"):
                m = re.match(r"^/(?:training|study|analysis)/([a-zA-Z0-9]+)", path, re.I)
                if not m:
                    self.send_json(400, {"error": "Could not find a Lichess puzzle ID in that link."})
                    return
                api_url = f"https://lichess.org/api/puzzle/{m.group(1)}"
                req = Request(api_url, headers={"User-Agent": "chesslab-local/1.0", "Accept": "application/json"})
                with urlopen(req, timeout=20) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                game_pgn = (data.get("game") or {}).get("pgn") or ""
                puzzle_info = data.get("puzzle") or {}
                self.send_json(200, {
                    "source": "lichess",
                    "title": f"Lichess Puzzle #{puzzle_info.get('id', m.group(1))}",
                    "pgn": game_pgn,
                    "initialPly": puzzle_info.get("initialPly", 0),
                    "solution": puzzle_info.get("solution") or [],
                    "url": raw_url,
                })
                return

            self.send_json(400, {
                "error": "Paste a Chess.com puzzle link, a Lichess puzzle link, or a position FEN."
            })
        except HTTPError as e:
            self.send_json(e.code, {"error": f"Remote server returned HTTP {e.code}."})
        except (URLError, TimeoutError, ConnectionError) as e:
            reason = getattr(e, "reason", e)
            self.send_json(503, {"error": f"Could not reach the puzzle server: {str(reason)[:200]}"})
        except Exception as e:
            self.send_json(500, {"error": f"Import error: {str(e)[:300]}"})

    def handle_import_game(self):
        """Fetch a public Lichess or Chess.com game PGN for full Game Review."""
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 8000:
                self.send_json(400, {"error": "Invalid request size."})
                return
            body = json.loads(self.rfile.read(length))
            raw_url = str(body.get("url", "")).strip()
            if not raw_url:
                self.send_json(400, {"error": "Please paste a Lichess or Chess.com game link."})
                return
            parsed = urlparse(raw_url)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                self.send_json(400, {"error": "That link is not a valid URL."})
                return
            host = parsed.netloc.lower()
            path = parsed.path or ""

            if host.endswith("lichess.org"):
                m = re.match(r"^/([a-zA-Z0-9]{8,12})(?:/|$)", path)
                if not m:
                    self.send_json(400, {"error": "Could not find a Lichess game ID in that link."})
                    return
                gid = m.group(1)[:8]
                api_url = f"https://lichess.org/game/export/{gid}?evals=false&clocks=false"
                req = Request(api_url, headers={"User-Agent": "chesslab-local/1.0", "Accept": "application/x-chess-pgn"})
                with urlopen(req, timeout=20) as resp:
                    pgn = resp.read().decode("utf-8", "replace").strip()
                if not pgn:
                    raise RuntimeError("Lichess returned an empty PGN.")
                self.send_json(200, {"source": "lichess", "title": f"Lichess Game #{gid}", "pgn": pgn, "url": raw_url})
                return

            if host.endswith("chess.com"):
                gm = re.match(r"^/game/(?:(live|daily)/)?(\d+)", path, re.I)
                if not gm:
                    self.send_json(400, {"error": "Use a Chess.com game link like chess.com/game/<id> or paste the PGN."})
                    return
                modes = [gm.group(1).lower()] if gm.group(1) else ["live", "daily"]
                gid = gm.group(2)
                data = None
                for mode in modes:
                    api_url = f"https://www.chess.com/callback/{mode}/game/{gid}"
                    try:
                        req = Request(api_url, headers={"User-Agent": "chesslab-local/1.0", "Accept": "application/json"})
                        with urlopen(req, timeout=20) as resp:
                            parsed_data = json.loads(resp.read().decode("utf-8", "replace"))
                        if parsed_data.get("game") and (parsed_data["game"].get("pgn") or parsed_data["game"].get("moveList")):
                            data = parsed_data
                            break
                    except HTTPError:
                        continue
                if not data:
                    self.send_json(422, {
                        "error": (
                            "Could not fetch this Chess.com game link automatically. "
                            "Pick it from your connected Chess.com account above, or paste its PGN directly."
                        )
                    })
                    return
                try:
                    pgn_headers = (data.get("game") or {}).get("pgnHeaders") or {}
                    move_list = (data.get("game") or {}).get("moveList") or ""
                    if data.get("game", {}).get("pgn"):
                        pgn = data["game"]["pgn"]
                        w = pgn_headers.get("White", "White")
                        b = pgn_headers.get("Black", "Black")
                        self.send_json(200, {"source": "chess.com", "title": f"{w} vs {b}", "pgn": pgn, "url": raw_url})
                        return
                    if move_list:
                        uci_moves = decode_chesscom_tcn(move_list)
                        if uci_moves:
                            w = pgn_headers.get("White", "White")
                            b = pgn_headers.get("Black", "Black")
                            init_fen = pgn_headers.get("FEN") or "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                            self.send_json(200, {
                                "source": "chess.com",
                                "title": f"{w} vs {b}",
                                "uciMoves": uci_moves,
                                "initialFen": init_fen,
                                "url": raw_url,
                            })
                            return
                    raise RuntimeError("No PGN or moveList found")
                except HTTPError:
                    self.send_json(422, {
                        "error": (
                            "Could not fetch this Chess.com game link automatically. "
                            "Pick it from your connected Chess.com account above, or paste its PGN directly."
                        )
                    })
                    return

            self.send_json(400, {"error": "Paste a Lichess game link or a Chess.com game link."})
        except HTTPError as e:
            self.send_json(e.code, {"error": f"Remote server returned HTTP {e.code}."})
        except (URLError, TimeoutError, ConnectionError) as e:
            reason = getattr(e, "reason", e)
            self.send_json(503, {"error": f"Could not reach the game server: {str(reason)[:200]}"})
        except Exception as e:
            self.send_json(500, {"error": f"Game import error: {str(e)[:300]}"})

    def send_json(self, status, data):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)


if __name__ == "__main__":
    ensure_stockfish_files()
    server = ThreadingHTTPServer(("127.0.0.1", 8000), Handler)
    print("chesslab is running at http://localhost:8000")
    print("AI tutor: " + (f"Gemini ({GEMINI_MODEL})" if GEMINI_API_KEY else "Stockfish Coach fallback (set GEMINI_API_KEY to enable Gemini)"))
    print("Keep this window open. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nchesslab stopped.")
