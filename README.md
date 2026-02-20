# DWG Cleaner — Prototype

An AI-powered tool to upload DWG/DXF drawings, visually inspect them, and clean furniture/symbols using Gemini Vision.

## Setup

### 1. Backend

```bash
cd backend
pip install -r requirements.txt

# Create your .env file
cp .env.example .env
# Edit .env and add your GEMINI_API_KEY

uvicorn main:app --reload --port 8000
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173

---

## Usage

1. **Upload** — Drop a DWG or DXF file onto the left panel
2. **View** — The drawing renders in the canvas. Pan with drag, zoom with scroll
3. **AI Analyze** — Click "AI Analyze Drawing" to let Gemini Vision detect the legend and identify furniture blocks/layers (requires GEMINI_API_KEY)
4. **Select** — Review AI suggestions (tagged with `AI`), add or remove from the selection manually
5. **Clean** — Choose DXF or DWG output format, click "Clean & Download"
6. **Download** — A `cleaned_drawing.zip` is saved to your computer

---

## Notes

- DWG output requires ODA File Converter CLI installed at `/usr/bin/ODAFileConverter`
- Download free from: https://www.opendesign.com/guestfiles/oda_file_converter
- Without it, output defaults to DXF regardless of selection
- Gemini model used: `gemini-1.5-flash` (free tier)
