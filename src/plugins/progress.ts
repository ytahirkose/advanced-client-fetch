/**
 * Progress tracking plugin for upload/download progress
 */

import type { Context, Middleware } from "../core/index";
import {
  copyResponseMeta,
  getRegisteredRequestBody,
  getRequestSize,
  registerRequestBody
} from "../core/index";

export interface ProgressPluginOptions {
  /** Enable upload progress tracking */
  enableUploadProgress?: boolean;
  /** Enable download progress tracking */
  enableDownloadProgress?: boolean;
  /** Progress event debounce interval in ms (the final event is always emitted) */
  debounceInterval?: number;
  /** Custom progress handler */
  onProgress?: (event: ProgressEvent, type: "upload" | "download") => void;
}

export interface ProgressEvent {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  percent?: number;
}

type ProgressCallback = (e: ProgressEvent) => void;

function trackStream(
  source: ReadableStream<Uint8Array>,
  total: number,
  debounceInterval: number,
  emit: (event: ProgressEvent) => void
): ReadableStream<Uint8Array> {
  // Debounce state is per stream (i.e. per request), never shared between requests
  let loaded = 0;
  let lastEmit = 0;
  const reader = source.getReader();
  const makeEvent = (): ProgressEvent => ({
    loaded,
    total,
    lengthComputable: total > 0,
    percent: total > 0 ? Math.min(100, (loaded / total) * 100) : undefined
  });

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          emit(makeEvent());
          controller.close();
          return;
        }
        loaded += value.byteLength;
        const now = Date.now();
        if (now - lastEmit >= debounceInterval) {
          lastEmit = now;
          emit(makeEvent());
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
}

/**
 * Progress tracking middleware.
 *
 * Per-request callbacks come from `RequestOptions.onUploadProgress` / `onDownloadProgress`
 * (exposed by the client as `ctx.meta.onUploadProgress` / `ctx.meta.onDownloadProgress`).
 * Upload progress requires a runtime that supports streaming request bodies (`duplex: 'half'`,
 * e.g. Node 18+); browsers generally do not support it for HTTP/1.1.
 */
export function progress(options: ProgressPluginOptions = {}): Middleware {
  const {
    enableUploadProgress = true,
    enableDownloadProgress = true,
    debounceInterval = 100,
    onProgress
  } = options;

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    const req = ctx.req;
    const uploadCb = ctx.meta?.onUploadProgress as ProgressCallback | undefined;

    if (enableUploadProgress && (uploadCb || onProgress) && req.body) {
      const total = getRequestSize(req);
      const registered = getRegisteredRequestBody(req);
      const progressStream = trackStream(req.body, total, debounceInterval, (event) => {
        uploadCb?.(event);
        onProgress?.(event, "upload");
      });

      const updatedReq = new Request(req, {
        body: progressStream,
        headers: req.headers,
        duplex: "half"
      } as RequestInit);
      if (registered !== undefined) registerRequestBody(updatedReq, registered);
      ctx.req = updatedReq;
      ctx.request = updatedReq;
    }

    await next();

    const res = ctx.res ?? ctx.response;
    const downloadCb = ctx.meta?.onDownloadProgress as ProgressCallback | undefined;

    if (enableDownloadProgress && res?.body && (downloadCb || onProgress)) {
      const contentLength = res.headers.get("content-length");
      const parsedLength = contentLength ? parseInt(contentLength, 10) : 0;
      const total = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0;
      const progressStream = trackStream(res.body, total, debounceInterval, (event) => {
        downloadCb?.(event);
        onProgress?.(event, "download");
      });

      const updatedRes = new Response(progressStream, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers
      });
      copyResponseMeta(updatedRes, res);
      ctx.res = updatedRes;
      ctx.response = updatedRes;
    }
  };
}

export default progress;
