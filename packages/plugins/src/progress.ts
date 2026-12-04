/**
 * Progress tracking plugin for upload/download progress
 */

import type { Middleware, Context } from '@advanced-client-fetch/core';

export interface ProgressPluginOptions {
  /** Enable upload progress tracking */
  enableUploadProgress?: boolean;
  /** Enable download progress tracking */
  enableDownloadProgress?: boolean;
  /** Progress event debounce interval in ms */
  debounceInterval?: number;
  /** Custom progress handler */
  onProgress?: (event: ProgressEvent, type: 'upload' | 'download') => void;
}

export interface ProgressEvent {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  percent?: number;
}

/**
 * Progress tracking middleware
 */
export function progress(options: ProgressPluginOptions = {}): Middleware {
  const {
    enableUploadProgress = true,
    enableDownloadProgress = true,
    debounceInterval = 100,
    onProgress
  } = options;

  let lastProgressTime = 0;

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    const req = ctx.req;
    const uploadCb = ctx.meta?.onUploadProgress as ((e: ProgressEvent) => void) | undefined;

    if (enableUploadProgress && (uploadCb || onProgress) && req.body instanceof ReadableStream) {
      const reader = req.body.getReader();
      let loaded = 0;
      const contentLength = req.headers.get('content-length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;

      const progressStream = new ReadableStream({
        start(controller) {
          function pump(): Promise<void> {
            return reader.read().then(({ done, value }) => {
              if (done) {
                controller.close();
                return;
              }

              loaded += value.length;
              const now = Date.now();
              if (now - lastProgressTime >= debounceInterval) {
                const progressEvent: ProgressEvent = {
                  loaded,
                  total,
                  lengthComputable: total > 0,
                  percent: total > 0 ? (loaded / total) * 100 : undefined
                };
                uploadCb?.(progressEvent);
                onProgress?.(progressEvent, 'upload');
                lastProgressTime = now;
              }

              controller.enqueue(value);
              return pump();
            });
          }
          return pump();
        }
      });

      const updatedReq = new Request(req, {
        body: progressStream,
        headers: req.headers,
        duplex: 'half'
      } as RequestInit);
      ctx.req = updatedReq;
      ctx.request = updatedReq;
    }

    await next();

    const res = ctx.res ?? ctx.response;
    const downloadCb = ctx.meta?.onDownloadProgress as ((e: ProgressEvent) => void) | undefined;

    if (enableDownloadProgress && res && (downloadCb || onProgress)) {
      const contentLength = res.headers.get('content-length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;
      const reader = res.body?.getReader();

      if (total > 0 && reader) {
        const activeReader = reader;
        let loaded = 0;
        const progressStream = new ReadableStream({
          start(controller) {
            function pump(): Promise<void> {
              return activeReader.read().then(({ done, value }) => {
                if (done) {
                  controller.close();
                  return;
                }

                loaded += value.length;
                const now = Date.now();
                if (now - lastProgressTime >= debounceInterval) {
                  const progressEvent: ProgressEvent = {
                    loaded,
                    total,
                    lengthComputable: true,
                    percent: (loaded / total) * 100
                  };
                  downloadCb?.(progressEvent);
                  onProgress?.(progressEvent, 'download');
                  lastProgressTime = now;
                }

                controller.enqueue(value);
                return pump();
              });
            }
            return pump();
          }
        });

        const updatedRes = new Response(progressStream, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers
        });
        ctx.res = updatedRes;
        ctx.response = updatedRes;
      }
    }
  };
}

export default progress;
