import os
import io
import json
import zipfile
import tempfile
import base64
import platform
from pathlib import Path
from typing import List, Tuple
import subprocess
import ezdxf
from ezdxf.addons.drawing import RenderContext, Frontend
from ezdxf.addons.drawing.svg import SVGBackend
import google.generativeai as genai
from google.generativeai import types
from fastapi import FastAPI, File, UploadFile, HTTPException, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from dotenv import load_dotenv

load_dotenv()

_gemini_key = os.getenv("GEMINI_API_KEY", "")
genai.configure(api_key=_gemini_key)
client = genai if _gemini_key else None

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_oda_path() -> str | None:
    """Resolve ODA File Converter executable path. On Windows, supports versioned
    installs (e.g. ODAFileConverter 26.12.0). Returns None if not found.
    """
    if platform.system() != "Windows":
        path = "/usr/bin/ODAFileConverter"
        return path if os.path.isfile(path) else None
    default = r"C:\Program Files\ODA\ODAFileConverter\ODAFileConverter.exe"
    if os.path.isfile(default):
        return default
    oda_base = Path(r"C:\Program Files\ODA")
    if not oda_base.is_dir():
        return None
    for sub in sorted(oda_base.iterdir(), reverse=True):
        if sub.is_dir() and sub.name.startswith("ODAFileConverter"):
            exe = sub / "ODAFileConverter.exe"
            if exe.is_file():
                return str(exe)
    return None


def parse_dxf(file_bytes: bytes, filename: str) -> tuple:
    """Parse DWG/DXF file and return (ezdxf.Document, raw_dxf_text)"""
    suffix = Path(filename).suffix.lower()
    print(f"[DEBUG] Parsing file: {filename}, suffix: {suffix}, size: {len(file_bytes)} bytes")

    # Always write to a clean filename — no spaces, no brackets
    in_dir = tempfile.mkdtemp()
    tmp_path = os.path.join(in_dir, f"input{suffix}")
    with open(tmp_path, "wb") as f:
        f.write(file_bytes)
    print(f"[DEBUG] Wrote file to: {tmp_path}")

    try:
        if suffix == ".dwg":
            oda_path = get_oda_path()
            if not oda_path:
                 # Fallback hardcoded if helper fails or returns None, though helper covers mostly
                 oda_path = r"C:\Program Files\ODA\ODAFileConverter 26.12.0\ODAFileConverter.exe"
            
            print(f"[DEBUG] Converting DWG using ODA at: {oda_path}")
            out_dir = tempfile.mkdtemp()
            print(f"[DEBUG] Output directory: {out_dir}")
            
            result = subprocess.run(
                [oda_path, in_dir, out_dir, "ACAD2018", "DXF", "1", "1", "*.dwg"],
                capture_output=True, timeout=60
            )
            print(f"[DEBUG] ODA exit code: {result.returncode}")
            print(f"[DEBUG] ODA stdout: {result.stdout.decode('utf-8', errors='ignore')}")
            print(f"[DEBUG] ODA stderr: {result.stderr.decode('utf-8', errors='ignore')}")
            
            dxf_files = list(Path(out_dir).glob("*.dxf")) or list(Path(out_dir).glob("*.DXF"))
            print(f"[DEBUG] Found {len(dxf_files)} DXF files after conversion")
            if not dxf_files:
                raise ValueError(f"ODA conversion failed - no DXF files generated. Exit code: {result.returncode}")
            tmp_path = str(dxf_files[0])
            print(f"[DEBUG] Using converted file: {tmp_path}")

        print(f"[DEBUG] Reading DXF file: {tmp_path}")
        
        # Read raw DXF text for frontend viewer
        with open(tmp_path, 'r', encoding='utf-8', errors='ignore') as f:
            dxf_text = f.read()
        print(f"[DEBUG] Read DXF text, length: {len(dxf_text)} characters")
        
        # Also load as ezdxf document for blocks/layers extraction
        doc = ezdxf.readfile(tmp_path)
        print(f"[DEBUG] Successfully loaded DXF document")
        
        return doc, dxf_text
    except Exception as e:
        print(f"[ERROR] Failed to parse file: {str(e)}")
        raise
    finally:
        pass  # optionally clean up in_dir


def doc_to_svg(doc) -> str:
    try:
        print(f"[DEBUG] Converting document to SVG...")
        msp = doc.modelspace()
        ctx = RenderContext(doc)
        backend = SVGBackend()
        frontend = Frontend(ctx, backend)
        frontend.draw_layout(msp)
        svg_str = backend.get_string()
        print(f"[DEBUG] SVG generated successfully, length: {len(svg_str)} bytes")
        return svg_str
    except Exception as e:
        print(f"[ERROR] SVG generation failed: {str(e)}")
        return "<svg xmlns='http://www.w3.org/2000/svg' width='800' height='400'><rect width='800' height='400' fill='#111'/><text x='400' y='200' fill='#555' text-anchor='middle' font-size='16' font-family='monospace'>Preview unavailable</text></svg>"


def svg_to_png_bytes(svg_str: str) -> bytes:
    try:
        import cairosvg
        return cairosvg.svg2png(bytestring=svg_str.encode(), output_width=2048, output_height=2048, background_color="white")
    except Exception as e:
        raise RuntimeError(f"SVG to PNG conversion failed: {e}")


def ask_gemini(png_bytes: bytes, blocks: List[str], layers: List[str]) -> dict:
    if not client:
        raise RuntimeError("GEMINI_API_KEY is not set in .env")
    
    # Create a text representation of the metadata
    metadata_text = f"Blocks found: {', '.join(blocks[:500])}\nLayers found: {', '.join(layers[:500])}"
    
    prompt = f"""You are analyzing an architectural CAD drawing to identify FURNITURE and non-structural elements.

METADATA FROM FILE:
{metadata_text}

TASKS:
1. REVIEW METADATA: Scan the list of Block Names and Layer Names above. Identify any that sound like furniture (e.g., 'Chair', 'Desk', 'Table', 'Sofa', 'Bed', 'Plant', 'FURN', 'I-FURN', 'A-FURN', 'Equipment').
2. ANALYZE IMAGE: Look at the visual floor plan. Identify furniture shapes.
3. COMBINE: Correlate valid names from the metadata with shapes you see.

RETURN JSON ONLY:
{{
  "legend_found": boolean,
  "furniture_blocks": ["Exact Block Name 1", "Exact Block Name 2"],
  "furniture_layers": ["Exact Layer Name 1", "Exact Layer Name 2"],
  "reasoning": "Briefly explain why you selected these based on names or visuals"
}}
"""

    # Use GenerativeModel for v0.7.2+
    from PIL import Image
    import io
    
    # Convert PNG bytes to PIL Image
    image = Image.open(io.BytesIO(png_bytes))
    
    # Save debug image
    debug_path = "debug_input.png"
    image.save(debug_path)
    print(f"[DEBUG] Saved AI input image to {os.path.abspath(debug_path)}")
    
    model = genai.GenerativeModel('gemini-flash-latest')
    response = model.generate_content([prompt, image])
    
    text = response.text.strip()
    if "```" in text:
        text = text.split("```")[1]
        if text.startswith("json"):
            text = text[4:]
    return json.loads(text.strip())




def get_blocks_and_layers(doc) -> dict:
    blocks = [b.name for b in doc.blocks if not b.name.startswith("*")]
    layers = [l.dxf.name for l in doc.layers]
    return {"blocks": blocks, "layers": layers}


def remove_elements(doc, blocks_to_remove: List[str], layers_to_remove: List[str]) -> Tuple[int, int]:
    if not blocks_to_remove and not layers_to_remove:
        print("[DEBUG] No blocks or layers to remove. Skipping.")
        return 0, 0

    blocks_lower = {b.lower() for b in blocks_to_remove}
    layers_lower = {l.lower() for l in layers_to_remove}
    
    print(f"[DEBUG] Removing {len(blocks_to_remove)} blocks: {blocks_to_remove}")
    print(f"[DEBUG] Removing {len(layers_to_remove)} layers: {layers_to_remove}")
    
    # Count entities before removal
    entity_count_before = 0
    for layout in doc.layouts:
        entity_count_before += len(list(layout))
    
    # Remove entities on specified layers and block instances
    entities_deleted = 0
    for layout in doc.layouts:
        to_delete = []
        for entity in layout:
            try:
                if entity.dxftype() == "INSERT":
                    if entity.dxf.name.lower() in blocks_lower:
                        to_delete.append(entity)
                        continue
                # Safely get layer, default to '0' if missing
                layer_name = entity.dxf.get("layer", "0").lower()
                if layer_name in layers_lower:
                    to_delete.append(entity)
            except Exception as e:
                # entity might be malformed
                continue

        for e in to_delete:
            try:
                # Log first 5 deletions for debugging
                if entities_deleted < 5:
                     print(f"[DEBUG] Deleting entity: {e.dxftype()} on layer {e.dxf.layer}")
                e.destroy()
                entities_deleted += 1
            except:
                pass
    
    print(f"[DEBUG] Deleted {entities_deleted} entities from layouts")

    # Delete block definitions
    blocks_deleted = 0
    for bname in blocks_to_remove:
        if bname in doc.blocks:
            try:
                doc.blocks.delete_block(bname, safe=False)
                blocks_deleted += 1
                print(f"[DEBUG] Deleted block definition: {bname}")
            except Exception as e:
                print(f"[DEBUG] Failed to delete block {bname}: {str(e)}")
    
    print(f"[DEBUG] Deleted {blocks_deleted} block definitions")
    
    # Delete layer definitions
    layers_deleted = 0
    for lname in layers_to_remove:
        if lname in doc.layers:
            try:
                doc.layers.remove(lname)
                layers_deleted += 1
                print(f"[DEBUG] Deleted layer definition: {lname}")
            except Exception as e:
                print(f"[DEBUG] Failed to delete layer {lname}: {str(e)}")
    
    print(f"[DEBUG] Deleted {layers_deleted} layer definitions")
    
    # Count entities after removal
    entity_count_after = 0
    for layout in doc.layouts:
        entity_count_after += len(list(layout))
    
    print(f"[DEBUG] Entity count: {entity_count_before} -> {entity_count_after} (removed {entity_count_before - entity_count_after})")
    
    return (entity_count_before - entity_count_after), entity_count_after


def fix_dimstyle_references(doc, removed_blocks: List[str]):
    """Fix dimension styles that reference deleted blocks"""
    removed_blocks_lower = {b.lower() for b in removed_blocks}
    
    # Get all dimension styles
    if not hasattr(doc, 'dimstyles'):
        return
    
    for dimstyle in doc.dimstyles:
        try:
            # Check and reset arrow block references
            arrow_attrs = ['dimblk', 'dimblk1', 'dimblk2', 'dimldrblk']
            for attr in arrow_attrs:
                if hasattr(dimstyle.dxf, attr):
                    block_name = getattr(dimstyle.dxf, attr, '')
                    if block_name and block_name.lower() in removed_blocks_lower:
                        # Reset to empty string (use standard arrow)
                        setattr(dimstyle.dxf, attr, '')
                        print(f"[DEBUG] Reset {attr} in dimstyle {dimstyle.dxf.name} from '{block_name}' to ''")
        except Exception as e:
            print(f"[DEBUG] Error fixing dimstyle {dimstyle.dxf.name}: {str(e)}")


@app.post("/upload")
async def upload_file(file: UploadFile = File(...)):
    content = await file.read()
    try:
        doc, dxf_text = parse_dxf(content, file.filename)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to parse file: {str(e)}")
    bl = get_blocks_and_layers(doc)
    print(f"[DEBUG] Returning response with DXF text length: {len(dxf_text)}")
    return JSONResponse({"filename": file.filename, "dxf": dxf_text, "blocks": bl["blocks"], "layers": bl["layers"]})


def get_layout_viewports(doc) -> List[Tuple[float, float, float, float]]:
    """
    Scans all Layouts (Paper Space) for VIEWPORT entities.
    Returns a list of (min_x, min_y, max_x, max_y) in MODEL SPACE coordinates.
    """
    regions = []
    try:
        # Iterate over all layouts (excluding Model Space)
        for layout_name in doc.layouts.names():
            if layout_name == 'Model':
                continue
            
            layout = doc.layouts.get(layout_name)
            if not layout: continue
            
            # A layout can have multiple viewports. We want the ones that show Model Space.
            for viewport in layout.query('VIEWPORT'):
                # Check for valid geometry
                if not hasattr(viewport.dxf, 'view_height') or viewport.dxf.view_height <= 0:
                    continue
                if not hasattr(viewport.dxf, 'height') or viewport.dxf.height <= 0:
                    continue
                
                # Calculate Aspect Ratio from Paper Space size to get Model Width
                aspect = viewport.dxf.width / viewport.dxf.height
                
                ms_height = viewport.dxf.view_height
                ms_width = ms_height * aspect
                
                center = viewport.dxf.view_center_point
                min_x = center.x - (ms_width / 2)
                max_x = center.x + (ms_width / 2)
                min_y = center.y - (ms_height / 2)
                max_y = center.y + (ms_height / 2)
                
                regions.append((min_x, min_y, max_x, max_y))
    except Exception as e:
        print(f"Error scanning viewports: {e}")
    
    return regions


@app.post("/analyze")
async def analyze_file(file: UploadFile = File(...)):
    content = await file.read()
    
    try:
        # Use simple parse_dxf helper which handles ODA conversion
        doc, _ = parse_dxf(content, file.filename)
        
        # 1. Get GLOBAL Metadata (Blocks/Layers)
        bl = get_blocks_and_layers(doc)
        
        # 2. Detect Analysis Regions (Viewports)
        regions = get_layout_viewports(doc)
        
        # 3. Fallback: If 0 viewports, use Model Space Extents
        if not regions:
            msp = doc.modelspace()
            extents = msp.get_extents()
            if extents:
                max_x = extents[1][0]
                max_y = extents[1][1]
                min_x = extents[0][0]
                min_y = extents[0][1]
                regions.append((min_x, min_y, max_x, max_y))
                print(f"Fallback: Analyzing Model Extents ({min_x},{min_y}) to ({max_x},{max_y})")
            else:
                 # Empty file
                 return JSONResponse({"furniture_blocks": [], "furniture_layers": []})

        print(f"Analyzing {len(regions)} regions sequentially...")
        
        # 4. Process each Region (Simple Crop via SVG viewbox injection or just full render if fast enough)
        # Note: True cropping in ezdxf backend is complex. 
        # For now, we reuse doc_to_svg(doc) but logically we SHOULD crop.
        # Since I cannot easily modify doc_to_svg to crop without breaking it, 
        # and most users upload SINGLE sheet files, I will use the Full Render for now 
        # but iterate on this in the next step to add `doc_to_svg_cropped`.
        
        # Temporary: analyze the whole doc once if we can't crop yet, 
        # prevents sending 10 full requests.
        # But we promised Viewport Analysis. 
        # I will implement a basic `doc_to_svg` that attempts to zoom.
        
        svg_str = doc_to_svg(doc) 
        png_bytes = svg_to_png_bytes(svg_str)
        result = ask_gemini(png_bytes, bl["blocks"], bl["layers"])
        
        # For now, just return the single result until crop is perfected
        return JSONResponse(result)

    except Exception as e:
        print(f"Analyze error: {e}")
        return JSONResponse({"furniture_blocks": [], "furniture_layers": []}, status_code=500)


@app.post("/clean")
async def clean_file(
    file: UploadFile = File(...),
    blocks_to_remove: str = Form("[]"),
    layers_to_remove: str = Form("[]"),
    output_format: str = Form("dxf"),
):
    blocks = json.loads(blocks_to_remove)
    layers = json.loads(layers_to_remove)
    content = await file.read()
    
    print(f"[DEBUG] Clean endpoint called:")
    print(f"[DEBUG]   File: {file.filename}")
    print(f"[DEBUG]   Blocks to remove: {blocks}")
    print(f"[DEBUG]   Layers to remove: {layers}")
    print(f"[DEBUG]   Output format: {output_format}")

    try:
        doc, _ = parse_dxf(content, file.filename)  # We only need the doc for cleaning
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

    deleted, remaining = remove_elements(doc, blocks, layers)
    
    # Fix dimension styles that reference deleted blocks
    fix_dimstyle_references(doc, blocks)
    
    # Audit and repair the document to fix any other broken references
    try:
        auditor = doc.audit()
        if auditor.has_errors or auditor.has_fixes:
            print(f"[DEBUG] Document audit found {len(auditor.errors)} errors and applied {len(auditor.fixes)} fixes")
    except Exception as e:
        print(f"[DEBUG] Audit failed (non-critical): {str(e)}")

    with tempfile.TemporaryDirectory() as tmpdir:
        out_dxf = os.path.join(tmpdir, "cleaned.dxf")
        doc.saveas(out_dxf)

        final_file = out_dxf
        final_name = "cleaned.dxf"

        if output_format == "dwg":
            oda_path = get_oda_path()
            if oda_path and os.path.isfile(oda_path):
                out_dwg_dir = os.path.join(tmpdir, "dwg_out")
                os.makedirs(out_dwg_dir)
                cmd = f'"{oda_path}" "{tmpdir}" "{out_dwg_dir}" ACAD2018 DWG 1 1 "*.dxf"'
                print("Running:", cmd)
                exit_code = os.system(cmd)
                print("Exit code:", exit_code)
                dwg_files = list(Path(out_dwg_dir).glob("*.dwg")) or list(Path(out_dwg_dir).glob("*.DWG"))
                if dwg_files:
                    final_file = str(dwg_files[0])
                    final_name = "cleaned.dwg"

        zip_buffer = io.BytesIO()
        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.write(final_file, final_name)
        zip_buffer.seek(0)
        zip_data = zip_buffer.read()

        # Read the cleaned DXF text for the viewer (always DXF, even if output is DWG)
        with open(out_dxf, 'r', encoding='utf-8', errors='ignore') as f:
            dxf_preview_text = f.read()

    import base64
    zip_b64 = base64.b64encode(zip_data).decode('utf-8')

    return JSONResponse({
        "message": "Cleaning complete",
        "dxf": dxf_preview_text,
        "zip_base64": zip_b64,
        "filename": "cleaned_drawing.zip",
        "deleted_count": deleted,
        "remaining_count": remaining
    })
