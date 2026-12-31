import { useState, useEffect, useCallback, useRef } from 'react';
import { FolderOpen, File, Download, Archive, RefreshCw, X, Loader, Eye, FileText, FileJson, FileCode, FileImage, FileVideo, Upload } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState';
import { apiClient, getApiBaseUrl } from '../../services/apiClient';
import { backendHealth } from '../../services/backendHealth';
import type { VFSFile, VFSListResult, VFSReadResult } from '@kalio/types';
import { HtmlIframeRenderer } from '../raapp/HtmlIframeRenderer';
import { isVideoPath, MAX_VIDEO_BYTES, VIDEO_ACCEPT } from './videoFiles';

interface ConversationFilesBarProps {
  sessionId: string;
  refreshSignal?: number;
  /** Workflow sessions whose files belong to this conversation (see workflowFileSessions.ts). */
  workflowSessionIds?: string[];
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function fileIcon(path: string, mimeType: string | undefined) {
  if (isVideoPath(path)) return <FileVideo size={16} className="text-warning" />;
  if (!mimeType) return <File size={16} className="text-muted" />;
  if (mimeType === 'text/markdown') return <FileText size={16} className="text-info" />;
  if (mimeType === 'application/json') return <FileJson size={16} className="text-success" />;
  if (mimeType.startsWith('image/')) return <FileImage size={16} className="text-warning" />;
  if (mimeType === 'text/html' || mimeType === 'text/css') return <FileCode size={16} className="text-error" />;
  if (mimeType.includes('javascript') || mimeType.includes('typescript')) return <FileCode size={16} className="text-accent" />;
  return <File size={16} className="text-muted" />;
}

const API_BASE = getApiBaseUrl();
const NO_SESSIONS: string[] = [];

const isHtml = (path: string) => /\.html?$/i.test(path);

export function ConversationFilesBar({ sessionId, refreshSignal, workflowSessionIds = NO_SESSIONS }: ConversationFilesBarProps) {
  const [files, setFiles] = useState<VFSFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<{ sessionId: string; path: string } | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [preview, setPreview] = useState('');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const sourceKey = [sessionId, ...workflowSessionIds].join('\n');
  const zipSessionIds = [...new Set(files.map((file) => file.sessionId))];

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const results = await Promise.all(sourceKey.split('\n').map((id) => apiClient.get<VFSListResult>(`/api/sessions/${id}/vfs`)));
      backendHealth.reportSuccess();
      setFiles(results.flatMap((res) => res.data.files));
      setListError(null);
    } catch (err: unknown) {
      backendHealth.reportFailure();
      console.error('[ConversationFilesBar] load failed', err);
      setFiles([]);
      setListError('Backend offline. Retrying connection; files will reload after recovery.');
    } finally {
      setLoading(false);
    }
  }, [sourceKey]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (refreshSignal) void refresh(); }, [refreshSignal, refresh]);

  const openModal = useCallback(() => {
    void refresh();
    dialogRef.current?.showModal();
  }, [refresh]);

  const openPreview = useCallback(async (fileSessionId: string, path: string) => {
    setSelected({ sessionId: fileSessionId, path });
    setShowCode(false);
    setPreviewFailed(false);
    // A video is streamed by the player below; reading it as text would only load binary noise.
    if (isVideoPath(path)) {
      setPreview('');
      setLoadingPreview(false);
      return;
    }
    setLoadingPreview(true);
    try {
      const res = await apiClient.get<VFSReadResult>(`/api/sessions/${fileSessionId}/vfs/read`, { params: { path } });
      setPreview(res.data.content);
    } catch {
      setPreview('Failed to load file.');
      setPreviewFailed(true);
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  const downloadFile = (file: { sessionId: string; path: string }) => {
    window.open(`${API_BASE}/api/sessions/${file.sessionId}/vfs/download?path=${encodeURIComponent(file.path)}`, '_blank');
  };

  const downloadZip = (fileSessionId: string) => {
    window.open(`${API_BASE}/api/sessions/${fileSessionId}/vfs/zip`, '_blank');
  };

  const uploadFile = useCallback(async (file: globalThis.File, filePath: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('filePath', filePath);
    setUploading(true);
    setUploadError(null);
    try {
      await apiClient.post(`/api/sessions/${sessionId}/vfs/${isVideoPath(filePath) ? 'upload-video' : 'upload-text'}`, form, {
        // Without this the client's JSON default turns the form into JSON and the server receives no file.
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      await refresh();
      await openPreview(sessionId, filePath);
    } catch (err: unknown) {
      console.error('[ConversationFilesBar] upload failed', err);
      setUploadError(formatUploadError(err));
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  }, [refresh, sessionId]);

  const chooseUpload = useCallback((fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    if (isVideoPath(file.name) && file.size > MAX_VIDEO_BYTES) {
      setUploadError(`Video is too large. The limit is ${MAX_VIDEO_BYTES / 1024 / 1024} MB.`);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      return;
    }
    const defaultPath = `${isVideoPath(file.name) ? 'videos' : 'project'}/${file.name}`;
    const filePath = window.prompt('Upload file to VFS path', defaultPath)?.trim();
    if (!filePath) {
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      return;
    }
    if (isVideoPath(file.name) !== isVideoPath(filePath)) {
      setUploadError('Keep the video extension (.mp4, .webm or .mov) in the VFS path.');
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      return;
    }
    void uploadFile(file, filePath);
  }, [uploadFile]);

  return (
    <>
      <button
        className="flex items-center gap-1.5 px-2 py-0.5 pointer-coarse:min-h-9 text-xs rounded hover:bg-base-300 transition-colors shrink-0"
        onClick={openModal}
        data-testid="conversation-files-toggle"
        title="Session files"
      >
        <FolderOpen size={12} className={files.length > 0 ? 'text-primary shrink-0' : 'text-muted shrink-0'} />
        <span className={files.length > 0 ? 'font-medium text-base-content/70' : 'font-medium text-base-content/70'}>Files</span>
        {files.length > 0
          ? <span className="badge badge-xs badge-primary">{files.length}</span>
          : <span className="text-2xs text-base-content/70">empty</span>
        }
        {loading && <Loader size={10} className="animate-spin text-muted ml-1" />}
      </button>

      <dialog ref={dialogRef} className="modal" data-testid="conversation-files-modal">
        <div className="modal-box w-11/12 max-w-4xl h-[70vh] flex flex-col p-0 bg-base-100">
          <div className="flex items-center gap-3 px-3 sm:px-5 py-3 border-b border-base-300 shrink-0">
            <FolderOpen size={18} className="hidden sm:block text-primary" />
            <h3 className="font-semibold text-base flex-1 min-w-0 truncate">Session Files</h3>
            <span className="hidden sm:inline text-xs text-muted font-mono">{files.length} file{files.length !== 1 ? 's' : ''}</span>
            <div className="flex items-center gap-1 shrink-0">
              <input
                ref={uploadInputRef}
                type="file"
                className="hidden"
                accept={`.css,.html,.js,.json,.md,.ts,.tsx,.txt,application/json,application/typescript,text/css,text/html,text/javascript,text/markdown,text/plain,text/x-typescript,${VIDEO_ACCEPT}`}
                onChange={(event) => chooseUpload(event.target.files)}
                data-testid="conversation-files-upload-input"
              />
              <button
                className="btn btn-ghost btn-sm gap-1"
                onClick={() => uploadInputRef.current?.click()}
                disabled={uploading}
                data-testid="conversation-files-upload"
                title="Upload a text or video file into VFS"
              >
                {uploading ? <Loader size={14} className="animate-spin" /> : <Upload size={14} />}
                <span className="text-xs">Upload</span>
              </button>
              {zipSessionIds.map((id, index) => (
                <button
                  key={id}
                  className="btn btn-ghost btn-sm gap-1"
                  onClick={() => downloadZip(id)}
                  data-testid="conversation-files-zip"
                  title={id === sessionId ? 'Download chat files as ZIP' : 'Download workflow files as ZIP'}
                >
                  <Archive size={14} />
                  <span className="text-xs">{zipSessionIds.length > 1 ? `ZIP ${index + 1}` : 'ZIP'}</span>
                </button>
              ))}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => void refresh()}
                disabled={loading}
                data-testid="conversation-files-refresh"
                title="Refresh"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              </button>
              <form method="dialog">
                <button className="btn btn-ghost btn-sm btn-square" aria-label="Close">
                  <X size={16} />
                </button>
              </form>
            </div>
          </div>

          {uploadError && (
            <div className="border-b border-error/20 bg-error/10 px-5 py-2 text-xs leading-5 text-error" data-testid="conversation-files-upload-error">
              {uploadError}
            </div>
          )}

          <div className="flex flex-1 flex-col overflow-hidden sm:flex-row">
            <div className="max-h-32 shrink-0 overflow-y-auto border-b border-base-300 bg-base-200/30 sm:max-h-none sm:w-64 sm:border-b-0 sm:border-r">
              {listError && (
                <div className="m-3 rounded border border-warning/25 bg-warning/10 p-2 text-2xs leading-4 text-warning" data-testid="conversation-files-list-error">
                  {listError}
                </div>
              )}
              {files.map((f) => (
                <button
                  key={`${f.sessionId}:${f.path}`}
                  className={`flex items-center gap-2 w-full px-3 py-2.5 text-left transition-colors hover:bg-base-200 ${
                    selected?.path === f.path && selected.sessionId === f.sessionId ? 'bg-primary/10 border-r-2 border-primary' : ''
                  }`}
                  onClick={() => void openPreview(f.sessionId, f.path)}
                  data-testid={`conv-file-${f.path.replace(/\//g, '-')}`}
                >
                  {fileIcon(f.path, f.mimeType)}
                  <div className="flex-1 min-w-0">
                    <div className="text-sm truncate font-medium">{f.path.split('/').pop()}</div>
                    {f.path.includes('/') && (
                      <div className="text-2xs text-muted truncate">{f.path}</div>
                    )}
                    <div className="text-2xs text-muted mt-0.5">
                      {formatSize(f.sizeBytes)} · {formatDate(f.updatedAt)}
                    </div>
                  </div>
                </button>
              ))}
              {files.length === 0 && !loading && !listError && (
                <EmptyState
                  icon={File}
                  title="No files yet"
                  hint="Ask the agent to create files — they'll appear here."
                  className="h-full justify-center p-4"
                />
              )}
              {loading && files.length === 0 && (
                <div className="flex items-center justify-center h-full">
                  <Loader size={20} className="animate-spin text-muted" />
                </div>
              )}
            </div>

            <div className="flex-1 flex flex-col overflow-hidden">
              {selected ? (
                <>
                  <div className="flex items-center gap-2 px-4 py-2 border-b border-base-300 bg-base-200/20 shrink-0">
                    <span className="text-xs font-mono text-muted truncate flex-1">{selected.path}</span>
                    {isHtml(selected.path) && !previewFailed && (
                      <button
                        className="btn btn-ghost btn-xs"
                        onClick={() => setShowCode((value) => !value)}
                        data-testid="conversation-files-view-toggle"
                      >
                        <span className="text-2xs">{showCode ? 'Show page' : 'Show code'}</span>
                      </button>
                    )}
                    <button
                      className="btn btn-ghost btn-xs gap-1"
                      onClick={() => downloadFile(selected)}
                      title="Download file"
                    >
                      <Download size={12} />
                      <span className="text-2xs">Download</span>
                    </button>
                  </div>
                  {loadingPreview ? (
                    <div className="flex-1 flex items-center justify-center">
                      <Loader size={20} className="animate-spin text-muted" />
                    </div>
                  ) : isVideoPath(selected.path) ? (
                    <div className="flex min-h-0 flex-1 items-center justify-center p-2">
                      <video
                        key={`${selected.sessionId}:${selected.path}`}
                        className="max-h-full max-w-full rounded"
                        src={`${API_BASE}/api/sessions/${selected.sessionId}/vfs/serve?path=${encodeURIComponent(selected.path)}`}
                        controls
                        preload="metadata"
                        data-testid="conversation-files-video"
                      />
                    </div>
                  ) : isHtml(selected.path) && !previewFailed && !showCode ? (
                    <div className="flex-1 overflow-auto p-2">
                      <HtmlIframeRenderer key={`${selected.sessionId}:${selected.path}`} html={preview} title={selected.path} minHeight={360} />
                    </div>
                  ) : (
                    <pre
                      className="flex-1 overflow-auto p-4 text-xs font-mono leading-relaxed text-base-content/80 whitespace-pre-wrap break-words"
                      data-testid="conversation-files-preview"
                    >
                      {preview}
                    </pre>
                  )}
                </>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 text-muted">
                  <Eye size={32} />
                  <p className="text-sm">Select a file to preview</p>
                </div>
              )}
            </div>
          </div>
        </div>
        <form method="dialog" className="modal-backdrop">
          <button>close</button>
        </form>
      </dialog>
    </>
  );
}

function formatUploadError(err: unknown): string {
  const response = typeof err === 'object' && err !== null && 'response' in err
    ? (err as { response?: { status?: number; data?: { message?: unknown } } }).response
    : undefined;
  if (response?.status === 413) {
    return 'Upload is too large for this endpoint. Use a smaller text file or split the project seed before uploading. Videos are limited to 100 MB.';
  }
  const message = response?.data?.message;
  if (typeof message === 'string' && message.length > 0) {
    return message;
  }
  return 'Upload failed. Check that the file is text or an mp4, webm or mov video, and under the upload limit.';
}
