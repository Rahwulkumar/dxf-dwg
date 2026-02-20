import os
import tempfile
import subprocess
from pathlib import Path

# ---- CHANGE THIS TO YOUR ACTUAL PATH ----
oda_path = r"C:\Program Files\ODA\ODAFileConverter 26.12.0\ODAFileConverter.exe"
# -----------------------------------------

# Input DWG file (ODA needs input dir + filter)
input_dwg = r"C:\Users\rahul\Downloads\House Electrical Installation [DWG] (1).dwg"
in_dir = str(Path(input_dwg).parent)
input_filter = Path(input_dwg).name

print("=== ODA DIAGNOSTIC ===\n")

# 1. Does the exe exist?
print(f"1. EXE exists: {os.path.exists(oda_path)}")
if not os.path.exists(oda_path):
    import glob
    found = glob.glob(r"C:\Program Files\ODA\**\ODAFileConverter.exe", recursive=True)
    found += glob.glob(r"C:\Program Files (x86)\ODA\**\ODAFileConverter.exe", recursive=True)
    print(f"   Searching... found: {found}")

# 2. Input dir + output dir
out_dir = tempfile.mkdtemp()
print(f"2. Input file:  {input_dwg}")
print(f"3. Input dir:   {in_dir}")
print(f"4. Output dir:  {out_dir}")

# 3. Build command (filter = exact filename so only this file is converted)
cmd = [oda_path, in_dir, out_dir, "ACAD2018", "DXF", "1", "1", input_filter]
print(f"5. Command: {cmd}\n")

# 4. Run with subprocess for real exit code + stderr
try:
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    print(f"6. Return code: {result.returncode}")
    print(f"7. STDOUT: {result.stdout!r}")
    print(f"8. STDERR: {result.stderr!r}")
except FileNotFoundError:
    print("6. ERROR: EXE not found by subprocess — path is wrong")
except subprocess.TimeoutExpired:
    print("6. ERROR: Timed out — ODA opened as GUI, not CLI mode")
except Exception as e:
    print(f"6. ERROR: {e}")