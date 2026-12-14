import { useState } from 'react';
import { Download, Maximize2 } from 'lucide-react';
import { resolveToolImageSrc } from '../../services/apiClient';

export interface ImageResultData {
  image_url: string;
  path?: string;
  model?: string;
  size?: string;
  format?: string;
  download_url?: string;
  message?: string;
  refCount?: number;
  durationMs?: number;
  iteratedFrom?: string;
}

export function ImageResultRenderer({ data }: { data: ImageResultData }) {
  const [expanded, setExpanded] = useState(false);
  const fileName = data.path?.split('/').pop() ?? 'image.png';
  const [failed, setFailed] = useState(false);
  const src = resolveToolImageSrc(data.image_url);
  // Inline bytes and VFS references download from the rendered source; absolute URLs keep using download_url as before.
  const downloadHref = src && !/^https?:\/\//i.test(data.image_url) ? src : data.download_url;
  const showManualLink = Boolean(data.download_url && downloadHref !== data.download_url);

  if (!src || failed) {
    return (
      <div className="mt-2 rounded-lg border border-base-300/30 px-2 py-1.5 text-[11px] text-base-content/50">
        Image file unavailable{data.path ? <span className="font-mono"> · {data.path}</span> : null}
      </div>
    );
  }

  return (
    <div className="mt-2 space-y-1">
      <div className="relative group inline-block">
        <img
          src={src}
          alt={data.message ?? 'Generated image'}
          onError={() => setFailed(true)}
          className="rounded-lg max-w-xs max-h-64 object-cover border border-base-300/30 cursor-pointer hover:opacity-95 transition-opacity"
          onClick={() => setExpanded(true)}
        />
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            type="button"
            title="View full size"
            className="btn btn-xs btn-circle bg-base-300/80 border-0 backdrop-blur-sm"
            onClick={() => setExpanded(true)}
          >
            <Maximize2 size={10} />
          </button>
          {downloadHref && (
            <a
              href={downloadHref}
              download={fileName}
              title="Download"
              className="btn btn-xs btn-circle bg-base-300/80 border-0 backdrop-blur-sm"
              onClick={(e) => e.stopPropagation()}
            >
              <Download size={10} />
            </a>
          )}
        </div>
      </div>

      {/* Metadata strip */}
      <div className="flex flex-wrap gap-2 text-[10px] font-mono text-base-content/30">
        {data.model && <span>{data.model}</span>}
        {data.size && <span>{data.size}</span>}
        {data.format && <span>.{data.format}</span>}
        {data.durationMs != null && <span>{(data.durationMs / 1000).toFixed(1)}s</span>}
        {data.refCount != null && <span>{data.refCount} ref(s)</span>}
        {data.path && <span className="text-base-content/20">{data.path}</span>}
      </div>

      {/* Full-size modal */}
      {expanded && (
        <dialog className="modal modal-open" onClick={() => setExpanded(false)}>
          <div className="modal-box max-w-4xl p-2" onClick={(e) => e.stopPropagation()}>
            <img
              src={src}
              alt={data.message ?? 'Generated image'}
              className="w-full h-auto rounded-lg"
            />
            <div className="flex items-center justify-between mt-2 px-1">
              <span className="font-mono text-[10px] text-base-content/30">{data.path}</span>
              <div className="flex gap-2">
                {data.download_url && (
                  <a
                    href={downloadHref}
                    download={fileName}
                    className="btn btn-xs btn-ghost gap-1"
                  >
                    <Download size={11} /> Download
                  </a>
                )}
                {showManualLink && (
                  <a
                    href={data.download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-xs btn-ghost"
                  >
                    Open original
                  </a>
                )}
                <button type="button" className="btn btn-xs btn-ghost" onClick={() => setExpanded(false)}>
                  Close
                </button>
              </div>
            </div>
          </div>
          <div className="modal-backdrop" onClick={() => setExpanded(false)} />
        </dialog>
      )}
    </div>
  );
}
