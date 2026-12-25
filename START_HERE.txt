Move sounds are enabled by default. Use the music-note control below the board to turn them off or on; the choice is saved in this browser. Check and checkmate have separate visual alerts. Sound cues are synthesized locally and do not need audio files or an internet connection.

CHESSLAB
=======

FIRST-TIME SETUP
----------------
1. Install Ollama for Windows:
   https://ollama.com/download/windows

2. Open PowerShell and download the recommended model:

   ollama pull qwen3.5:4b

   The download is approximately 3.3–4.0 GB. This step needs internet.
   The model is stored on your computer and can run locally afterward.

3. Open this chesslab folder in File Explorer.
4. Click the address bar, type powershell, and press Enter.
5. Start chesslab:

   py run_chesslab.py

6. Open this URL in your browser:

   http://localhost:8000

Ollama normally runs as a background app on Windows. Make sure the Ollama
app is open before chatting. No API key or paid API account is needed.

EVERYDAY STARTUP
----------------
1. Open the Ollama app (if it is not already running).
2. Open PowerShell inside this chesslab folder.
3. Run:

   py run_chesslab.py

4. Visit http://localhost:8000

Keep the PowerShell window open while you use chesslab. Press Ctrl+C in that
window to stop the chesslab server. Ollama runs separately.

RECOMMENDED LOCAL MODEL
----------------------
Model: qwen3.5:4b
Ollama tag: qwen3.5:4b

This 4-billion-parameter model is a practical starting point for a Windows
computer with 16 GB RAM and Intel integrated graphics. It uses system memory
and CPU; responses may be slower than a hosted AI service, but there are no
per-token charges. You can change the model in PowerShell before starting:

   $env:OLLAMA_MODEL="another-model-tag"; py run_chesslab.py

Ollama local API:
http://localhost:11434

Model page:
https://ollama.com/library/qwen3.5

STOCKFISH ENGINE
----------------
The first time you run chesslab, the server automatically downloads these two
files into assets/engine/:

- stockfish-19-lite-single.js
- stockfish-19-lite-single.wasm

They come from the official Stockfish.js 19.0.1 release. This is the lite,
single-threaded build. An internet connection is required for this first download.
Later launches use the local files and do not download them again.

Release: https://github.com/nmrugg/stockfish.js/releases/tag/v19.0.1
Source:  https://github.com/nmrugg/stockfish.js
License: https://github.com/nmrugg/stockfish.js/blob/v19.0.1/Copying.txt

OFFLINE USE
-----------
After Ollama and the model are installed, and the Stockfish files have been
downloaded, the chess tutor and local Stockfish analysis can run without an
internet connection.

The tutor chat automatically resets when you load a daily puzzle into the analysis studio. You can also use “clear chat” at any time.

The daily puzzle is retrieved from Chess.com's public puzzle API, so fetching
a new daily puzzle or refreshing it still needs internet. A puzzle already
loaded and cached in the browser can be revisited offline.

NOTES
-----
- Do not open index.html directly. Use http://localhost:8000 instead.
- Keep the chesslab PowerShell window open while using the website.
- Keep Ollama running while using the AI tutor.
- The first-time Ollama model and Stockfish downloads require internet.


DESIGN
Olive & Cream is used throughout the interface in both dark and light modes. Use the theme control on the welcome screen or in the workspace.


CHESS.COM CLASSIC MOVE SOUNDS
The Chess.com classic sound option uses the default MP3 files referenced in the Chess.com community thread. On first launch, run_chesslab.py attempts to download these files into assets/sounds. An internet connection is required for this one-time download. If a download fails, restart the server when internet access is available.

EDIT MODE
In a loaded puzzle, use the edit button beside the move navigation controls to switch to edit mode. Both colours become playable and Stockfish stops making automatic replies. Toggle edit mode off to return to the puzzle's normal side-to-move control.

