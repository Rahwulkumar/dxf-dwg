import { useState, useRef, useCallback, useEffect } from "react";
import { DxfViewer } from "dxf-viewer";

const API = "/api";

const STATUS = {
  IDLE: "idle",
  UPLOADING: "uploading",
  READY: "ready",
  ANALYZING: "analyzing",
  CLEANING: "cleaning",
  DONE: "done",
};

export default function App() {
  const [status, setStatus] = useState(STATUS.IDLE);
  const [file, setFile] = useState(null);
  const [dxfText, setDxfText] = useState("");
  const [cleanedDxfText, setCleanedDxfText] = useState("");
  const [viewMode, setViewMode] = useState("original"); // "original" | "cleaned"
  const [blocks, setBlocks] = useState([]);
  const [layers, setLayers] = useState([]);
  const [selectedBlocks, setSelectedBlocks] = useState([]);
  const [selectedLayers, setSelectedLayers] = useState([]);
  const [outputFormat, setOutputFormat] = useState("dxf");
  const [aiResult, setAiResult] = useState(null);
  const [error, setError] = useState("");
  const [blockSearch, setBlockSearch] = useState("");
  const [layerSearch, setLayerSearch] = useState("");
  const fileRef = useRef();
  
  // Dual Viewer Refs
  const containerOriginalRef = useRef();
  const containerCleanedRef = useRef();
  const viewerOriginalRef = useRef(null);
  const viewerCleanedRef = useRef(null);

  const handleDrop = useCallback(async (e) => {
    e.preventDefault();
    const dropped = e.dataTransfer?.files[0] || e.target.files[0];
    if (!dropped) return;
    const ext = dropped.name.split(".").pop().toLowerCase();
    if (!["dxf", "dwg"].includes(ext)) {
      setError("Only DWG or DXF files are supported.");
      return;
    }
    setFile(dropped);
    setError("");
    await uploadFile(dropped);
  }, []);

  const uploadFile = async (f) => {
    setStatus(STATUS.UPLOADING)
    const form = new FormData()
    form.append('file', f)
    try {
      const res = await fetch(`${API}/upload`, { method: 'POST', body: form })
      if (!res.ok) throw new Error((await res.json()).detail)
      const data = await res.json()
      console.log('Upload response:', data)
      console.log('DXF text length:', data.dxf?.length)
      setDxfText(data.dxf)
      setCleanedDxfText("")
      setViewMode("original")
      setBlocks(data.blocks)
      setLayers(data.layers)
      setSelectedBlocks([])
      setSelectedLayers([])
      setAiResult(null)
      setStatus(STATUS.READY)
    } catch (e) {
      console.error('Upload error:', e)
      setError(e.message)
      setStatus(STATUS.IDLE)
    }
  };

  const runAnalysis = async () => {
    if (!file) return;
    setStatus(STATUS.ANALYZING);
    setError("");
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch(`${API}/analyze`, { method: "POST", body: form });
      if (!res.ok) throw new Error((await res.json()).detail);
      const data = await res.json();
      setAiResult(data);
      // Auto-select AI suggestions
      setSelectedBlocks((prev) => [
        ...new Set([...prev, ...(data.furniture_blocks || [])]),
      ]);
      setSelectedLayers((prev) => [
        ...new Set([...prev, ...(data.furniture_layers || [])]),
      ]);
      setStatus(STATUS.READY);
    } catch (e) {
      setError(e.message);
      setStatus(STATUS.READY);
    }
  };

  // Shared helper: call /clean and return parsed data
  const callCleanApi = async () => {
    const form = new FormData();
    form.append("file", file);
    form.append("blocks_to_remove", JSON.stringify(selectedBlocks));
    form.append("layers_to_remove", JSON.stringify(selectedLayers));
    form.append("output_format", outputFormat);
    const res = await fetch(`${API}/clean`, { method: "POST", body: form });
    if (!res.ok) throw new Error((await res.json()).detail);
    return await res.json();
  };

  // Helper: trigger ZIP download from base64 string
  const triggerDownload = (data) => {
    const byteCharacters = atob(data.zip_base64);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    const blob = new Blob([byteArray], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = data.filename || "cleaned_drawing.zip";
    a.click();
    URL.revokeObjectURL(url);
  };

  // Button 1: Clean & Download — downloads ZIP, does NOT update viewer
  const runCleanAndDownload = async () => {
    if (!file) return;
    setStatus(STATUS.CLEANING);
    setError("");
    try {
      const data = await callCleanApi();
      triggerDownload(data);
      setStatus(STATUS.DONE);
    } catch (e) {
      console.error(e);
      setError(e.message);
      setStatus(STATUS.READY);
    }
  };

  // Button 2: Display & Compare — updates viewer, shows toggle, only DISPLAYS
  const runDisplayAndCompare = async () => {
    if (!file) return;
    setStatus(STATUS.CLEANING);
    setError("");
    try {
      console.log("[App] Requesting clean and display...");
      const data = await callCleanApi();
      
      console.log("[App] Clean response received", { 
        dxfLength: data.dxf?.length,
        filename: data.filename 
      });

      if (!data.dxf || data.dxf.length === 0) {
        throw new Error("Server returned empty DXF data");
      }

      setCleanedDxfText(data.dxf);
      setViewMode("cleaned");
      // triggerDownload(data); // Removed download trigger
      setStatus(STATUS.READY); // Use READY instead of DONE to avoid "Download started" toast
      
      // Feedback on deletion count
      const deleted = data.deleted_count || 0;
      const remaining = data.remaining_count || 0;
      
      if (remaining === 0) {
        alert(`⚠️ WARNING: You deleted EVERYTHING!\n\nDeleted: ${deleted}\nRemaining: 0\n\nPlease check your Block/Layer selections.`);
      } else {
        alert(`Switched to Cleaned View!\n\nDeleted: ${deleted}\nRemaining: ${remaining}`);
      }
    } catch (e) {
      console.error("[App] Display error:", e);
      setError(e.message);
      setStatus(STATUS.READY);
    }
  };

  // Initialize Original DXF Viewer
  useEffect(() => {
    if (!dxfText || !containerOriginalRef.current) return;

    console.log(`[DXF Viewer] Initializing ORIGINAL viewer...`);
    
    // Clear previous viewer if exists
    if (viewerOriginalRef.current) {
      viewerOriginalRef.current.Destroy();
      viewerOriginalRef.current = null;
    }

    const container = containerOriginalRef.current;
    
    // Clear container content manually just in case
    container.innerHTML = "";

    const viewer = new DxfViewer(container, {
      autoResize: true,
      colorCorrection: true,
    });

    const blob = new Blob([dxfText], { type: 'application/dxf' });
    const url = URL.createObjectURL(blob);

    viewer.Load({
      url: url,
      fonts: [],
    }).then(() => {
      console.log('[DXF Viewer] ORIGINAL loaded successfully');
      URL.revokeObjectURL(url);
      viewer.Render();
    }).catch((err) => {
      console.error('[DXF Viewer] Failed to load ORIGINAL DXF:', err);
      URL.revokeObjectURL(url);
      setError('Failed to render DXF preview');
    });

    viewerOriginalRef.current = viewer;

    return () => {
      if (viewerOriginalRef.current) {
        viewerOriginalRef.current.Destroy();
        viewerOriginalRef.current = null;
      }
    };
  }, [dxfText]); // Only re-run if ORIGINAL text changes (Upload)

  // Initialize Cleaned DXF Viewer
  useEffect(() => {
    if (!cleanedDxfText || !containerCleanedRef.current) return;

    console.log(`[DXF Viewer] Initializing CLEANED viewer...`);
    
    // Clear previous viewer if exists
    if (viewerCleanedRef.current) {
      viewerCleanedRef.current.Destroy();
      viewerCleanedRef.current = null;
    }

    const container = containerCleanedRef.current;
    
    // Clear container content manually just in case
    container.innerHTML = "";

    const viewer = new DxfViewer(container, {
      autoResize: true,
      colorCorrection: true,
    });

    const blob = new Blob([cleanedDxfText], { type: 'application/dxf' });
    const url = URL.createObjectURL(blob);

    viewer.Load({
      url: url,
      fonts: [],
    }).then(() => {
      console.log('[DXF Viewer] CLEANED loaded successfully');
      URL.revokeObjectURL(url);
      viewer.Render();
    }).catch((err) => {
      console.error('[DXF Viewer] Failed to load CLEANED DXF:', err);
      URL.revokeObjectURL(url);
      setError('Failed to render Cleaned DXF preview');
    });

    viewerCleanedRef.current = viewer;

    return () => {
      if (viewerCleanedRef.current) {
        viewerCleanedRef.current.Destroy();
        viewerCleanedRef.current = null;
      }
    };
  }, [cleanedDxfText]); // Only re-run if CLEANED text changes (Clean)

  // Toggle helpers
  const toggleBlock = (name) =>
    setSelectedBlocks((p) =>
      p.includes(name) ? p.filter((x) => x !== name) : [...p, name],
    );
  const toggleLayer = (name) =>
    setSelectedLayers((p) =>
      p.includes(name) ? p.filter((x) => x !== name) : [...p, name],
    );

  const filteredBlocks = blocks.filter((b) =>
    b.toLowerCase().includes(blockSearch.toLowerCase()),
  );
  const filteredLayers = layers.filter((l) =>
    l.toLowerCase().includes(layerSearch.toLowerCase()),
  );

  const isLoading = [
    STATUS.UPLOADING,
    STATUS.ANALYZING,
    STATUS.CLEANING,
  ].includes(status);

  return (
    <div className="min-h-screen bg-[#0a0a0f] text-[#e8e8f0]">
      {/* Header */}
      <header className="border-b border-[#1e1e2e] px-8 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded bg-[#5b4fcf] flex items-center justify-center text-xs font-bold">
            DC
          </div>
          <span className="font-['Syne'] font-700 text-lg tracking-tight">
            DWG Cleaner
          </span>
          <span className="text-[10px] text-[#555] ml-2 font-mono">
            PROTOTYPE v0.1
          </span>
        </div>
        
        {/* Toggle UI */}
        {cleanedDxfText && (
          <div className="flex bg-[#1e1e2e] rounded p-1 gap-1">
             <button
               onClick={() => setViewMode("original")}
               className={`px-3 py-1 rounded text-xs font-mono transition-all ${
                 viewMode === "original" ? "bg-[#5b4fcf] text-white" : "text-[#777] hover:text-[#aaa]"
               }`}
             >
               Original
             </button>
             <button
               onClick={() => setViewMode("cleaned")}
               className={`px-3 py-1 rounded text-xs font-mono transition-all ${
                 viewMode === "cleaned" ? "bg-[#5b4fcf] text-white" : "text-[#777] hover:text-[#aaa]"
               }`}
             >
               Cleaned
             </button>
          </div>
        )}

        {status === STATUS.READY && !cleanedDxfText && (
          <div className="flex items-center gap-2 text-xs text-[#555]">
            <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></span>
            {file?.name}
          </div>
        )}
      </header>

      <div className="flex h-[calc(100vh-57px)]">
        {/* Left Panel */}
        <div className="w-[320px] border-r border-[#1e1e2e] flex flex-col overflow-hidden">
          {/* Upload Zone */}
          <div
            className={`m-4 border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-all
              ${
                status === STATUS.IDLE || status === STATUS.READY
                  ? "border-[#2a2a3a] hover:border-[#5b4fcf] hover:bg-[#111120]"
                  : "border-[#1e1e2e] opacity-50 pointer-events-none"
              }`}
            onDrop={handleDrop}
            onDragOver={(e) => e.preventDefault()}
            onClick={() => fileRef.current?.click()}
          >
            <input
              ref={fileRef}
              type="file"
              accept=".dwg,.dxf"
              className="hidden"
              onChange={handleDrop}
            />
            <div className="text-2xl mb-2">⬆</div>
            <div className="text-xs text-[#888]">
              {status === STATUS.UPLOADING
                ? "Parsing file..."
                : "Drop DWG / DXF here"}
            </div>
            <div className="text-[10px] text-[#555] mt-1">
              or click to browse
            </div>
          </div>

          {error && (
            <div className="mx-4 mb-3 px-3 py-2 bg-red-900/30 border border-red-800 rounded text-xs text-red-400">
              {error}
            </div>
          )}

          {status !== STATUS.IDLE && status !== STATUS.UPLOADING && (
            <>
              {/* AI Analyze Button */}
              <div className="px-4 mb-4">
                <button
                  onClick={runAnalysis}
                  disabled={isLoading}
                  className="w-full py-2.5 rounded-lg bg-[#1e1e30] hover:bg-[#252538] border border-[#2e2e4e] text-xs font-mono transition-all disabled:opacity-40 flex items-center justify-center gap-2"
                >
                  {status === STATUS.ANALYZING ? (
                    <>
                      <Spinner /> Analyzing with Gemini...
                    </>
                  ) : (
                    <>
                      <span className="text-[#7c6fcd]">✦</span> AI Analyze
                      Drawing
                    </>
                  )}
                </button>
                {aiResult && (
                  <div className="mt-2 px-3 py-2 bg-[#0f1f0f] border border-[#1a3a1a] rounded text-[10px] text-[#5a9a5a]">
                    {aiResult.legend_found
                      ? "✓ Legend detected"
                      : "○ No legend found"}{" "}
                    — {aiResult.furniture_blocks?.length || 0} furniture blocks,{" "}
                    {aiResult.furniture_layers?.length || 0} layers identified
                  </div>
                )}
              </div>

              {/* Blocks List */}
              <SideSection
                title="BLOCKS"
                count={selectedBlocks.length}
                total={blocks.length}
                search={blockSearch}
                onSearch={setBlockSearch}
                items={filteredBlocks}
                selected={selectedBlocks}
                onToggle={toggleBlock}
                aiSuggested={aiResult?.furniture_blocks || []}
              />

              {/* Layers List */}
              <SideSection
                title="LAYERS"
                count={selectedLayers.length}
                total={layers.length}
                search={layerSearch}
                onSearch={setLayerSearch}
                items={filteredLayers}
                selected={selectedLayers}
                onToggle={toggleLayer}
                aiSuggested={aiResult?.furniture_layers || []}
              />

              {/* Output Format + Clean */}
              <div className="p-4 border-t border-[#1e1e2e] mt-auto">
                <div className="flex gap-2 mb-3">
                  {["dxf", "dwg"].map((fmt) => (
                    <button
                      key={fmt}
                      onClick={() => setOutputFormat(fmt)}
                      className={`flex-1 py-1.5 rounded text-xs font-mono uppercase transition-all
                        ${
                          outputFormat === fmt
                            ? "bg-[#5b4fcf] text-white"
                            : "bg-[#1e1e2e] text-[#666] hover:text-[#aaa]"
                        }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>

                <button
                  onClick={runCleanAndDownload}
                  disabled={
                    isLoading ||
                    (selectedBlocks.length === 0 && selectedLayers.length === 0)
                  }
                  className="w-full py-3 rounded-lg bg-[#5b4fcf] hover:bg-[#6b5fdf] text-white text-sm font-['Syne'] font-600 transition-all disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {status === STATUS.CLEANING ? (
                    <>
                      <Spinner /> Cleaning...
                    </>
                  ) : (
                    <>⌫ Clean &amp; Download</>
                  )}
                </button>

                <button
                  onClick={runDisplayAndCompare}
                  disabled={
                    isLoading ||
                    (selectedBlocks.length === 0 && selectedLayers.length === 0)
                  }
                  className="w-full py-2 rounded-lg border border-[#5b4fcf] text-[#9a8fff] text-sm font-['Syne'] font-600 transition-all disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2 hover:bg-[#5b4fcf]/10 mt-2"
                >
                  {status === STATUS.CLEANING ? (
                    <>
                      <Spinner /> Cleaning...
                    </>
                  ) : (
                    <>⧉ Display &amp; Compare</>
                  )}
                </button>

                {(selectedBlocks.length > 0 || selectedLayers.length > 0) && (
                  <div className="mt-2 text-[10px] text-[#555] text-center">
                    {selectedBlocks.length} blocks + {selectedLayers.length}{" "}
                    layers selected
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Main Canvas Area */}
        <div className="flex-1 overflow-hidden bg-[#07070d] relative">
          
          {/* Status Overlay */}
          {status === STATUS.IDLE && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center z-50 pointer-events-none">
              <div className="text-6xl mb-6 opacity-10">⬡</div>
              <div className="font-['Syne'] text-2xl font-700 text-[#333] mb-2">
                Upload a Drawing
              </div>
              <div className="text-xs text-[#333]">
                DWG or DXF — drop it on the left panel
              </div>
            </div>
          )}

          {status === STATUS.UPLOADING && (
            <div className="absolute inset-0 flex items-center justify-center z-50 bg-[#07070d]/80">
              <div className="text-center">
                <Spinner size="lg" />
                <div className="mt-4 text-xs text-[#555]">
                  Parsing drawing...
                </div>
              </div>
            </div>
          )}

          {status === STATUS.DONE && (
            <div className="absolute bottom-6 right-6 bg-green-900/80 border border-green-700 rounded-lg px-4 py-3 text-sm text-green-300 flex items-center gap-2 z-50">
              <span>✓</span> Download started — cleaned_drawing.zip
            </div>
          )}

          {/* DUAL VIEWERS - Position Absolute to overlap perfectly */}
          
          {/* 1. ORIGINAL VIEWER */}
          <div
            ref={containerOriginalRef}
            className="absolute inset-0 w-full h-full transition-opacity duration-300"
            style={{ 
              opacity: viewMode === "original" ? 1 : 0,
              pointerEvents: viewMode === "original" ? "auto" : "none",
              zIndex: viewMode === "original" ? 10 : 0
            }}
          />

          {/* 2. CLEANED VIEWER */}
          <div
            ref={containerCleanedRef}
            className="absolute inset-0 w-full h-full transition-opacity duration-300"
            style={{ 
              opacity: viewMode === "cleaned" ? 1 : 0, 
              pointerEvents: viewMode === "cleaned" ? "auto" : "none",
              zIndex: viewMode === "cleaned" ? 10 : 0
            }}
          />

        </div>
      </div>
    </div>
  );
}

function SideSection({
  title,
  count,
  total,
  search,
  onSearch,
  items,
  selected,
  onToggle,
  aiSuggested,
}) {
  return (
    <div
      className="flex flex-col px-4 mb-3 min-h-0"
      style={{ flex: "1 1 0", maxHeight: "200px" }}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] font-mono text-[#555] tracking-widest">
          {title}
        </span>
        <span className="text-[10px] text-[#5b4fcf]">
          {count}/{total}
        </span>
      </div>
      <input
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder="search..."
        className="w-full bg-[#111118] border border-[#1e1e2e] rounded px-2 py-1 text-xs font-mono text-[#aaa] placeholder-[#333] focus:outline-none focus:border-[#3a3a5a] mb-2"
      />
      <div className="overflow-y-auto flex-1 space-y-0.5">
        {items.map((item) => {
          const isSelected = selected.includes(item);
          const isAI = aiSuggested.includes(item);
          return (
            <div
              key={item}
              onClick={() => onToggle(item)}
              className={`flex items-center gap-2 px-2 py-1 rounded cursor-pointer text-xs font-mono transition-all
                ${isSelected ? "bg-[#1e1830] text-[#9a8fff]" : "text-[#555] hover:text-[#888] hover:bg-[#111118]"}`}
            >
              <span
                className={`w-3 h-3 rounded-sm border flex-shrink-0 flex items-center justify-center text-[8px]
                ${isSelected ? "bg-[#5b4fcf] border-[#5b4fcf]" : "border-[#333]"}`}
              >
                {isSelected && "✓"}
              </span>
              <span className="truncate flex-1">{item}</span>
              {isAI && (
                <span className="text-[8px] text-[#7c6fcd] flex-shrink-0">
                  AI
                </span>
              )}
            </div>
          );
        })}
        {items.length === 0 && (
          <div className="text-[10px] text-[#333] px-2 py-1">No results</div>
        )}
      </div>
    </div>
  );
}

function CanvasBtn({ onClick, children }) {
  return (
    <button
      onClick={onClick}
      className="w-8 h-8 bg-[#111118]/80 backdrop-blur border border-[#2a2a3a] rounded text-sm text-[#666] hover:text-[#aaa] hover:border-[#3a3a5a] transition-all"
    >
      {children}
    </button>
  );
}

function Spinner({ size = "sm" }) {
  const s = size === "lg" ? "w-8 h-8" : "w-3 h-3";
  return (
    <div
      className={`${s} border-2 border-[#333] border-t-[#7c6fcd] rounded-full animate-spin`}
    />
  );
}
