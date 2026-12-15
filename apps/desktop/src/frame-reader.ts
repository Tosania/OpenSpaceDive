import { closeSync, openSync, readSync } from "node:fs";
import { desktopCapturer, nativeImage, screen } from "electron";
import {
  SHM_HEADER_BYTES,
  parseFrameHeader,
  type EncodedFrame,
} from "@openspacedive/core";

export interface FrameReaderOptions {
  maxEdge: number;
  jpegQuality: number;
}

/**
 * Reads the latest frame from the Rust driver's seqlock shared buffer file via OS page cache
 * (zero native C++ addon required), and falls back to Chromium's `desktopCapturer` when the
 * driver's native capture stream isn't active (e.g. Windows prior to native WGC, or --stub).
 */
export class FrameReader {
  private shmPath: string | null = null;
  private fd: number | null = null;
  private fallbackSeq = 0;

  constructor(private readonly options: FrameReaderOptions) {}

  setShmPath(path: string | null): void {
    if (this.shmPath === path) return;
    this.close();
    this.shmPath = path;
  }

  close(): void {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        // ignore
      }
      this.fd = null;
    }
  }

  private readFromShm(): EncodedFrame | null {
    if (!this.shmPath) return null;
    try {
      if (this.fd === null) {
        this.fd = openSync(this.shmPath, "r");
      }
      const headerBuf = Buffer.allocUnsafe(SHM_HEADER_BYTES);
      const headerView = new DataView(headerBuf.buffer, headerBuf.byteOffset, headerBuf.byteLength);

      for (let attempt = 0; attempt < 4; attempt++) {
        const n1 = readSync(this.fd, headerBuf, 0, SHM_HEADER_BYTES, 0);
        if (n1 < SHM_HEADER_BYTES) return null;
        const hdr = parseFrameHeader(headerView);
        if (!hdr || hdr.width === 0 || hdr.height === 0) continue;

        const payloadBytes = hdr.width * hdr.height * 4;
        const pixels = Buffer.allocUnsafe(payloadBytes);
        let offset = 0;
        while (offset < payloadBytes) {
          const got = readSync(this.fd, pixels, offset, payloadBytes - offset, SHM_HEADER_BYTES + offset);
          if (got <= 0) return null;
          offset += got;
        }

        // Verify seqlock stayed identical across the read.
        const n2 = readSync(this.fd, headerBuf, 0, SHM_HEADER_BYTES, 0);
        if (n2 < SHM_HEADER_BYTES) return null;
        const hdr2 = parseFrameHeader(headerView);
        if (!hdr2 || hdr2.seq !== hdr.seq) continue;

        if (hdr.format === "rgba8") {
          // Electron nativeImage.createFromBitmap expects BGRA byte order.
          for (let i = 0; i < payloadBytes; i += 4) {
            const r = pixels[i]!;
            pixels[i] = pixels[i + 2]!;
            pixels[i + 2] = r;
          }
        }

        const img = nativeImage.createFromBitmap(pixels, {
          width: hdr.width,
          height: hdr.height,
        });
        const jpeg = img.toJPEG(this.options.jpegQuality);
        const thumbW = Math.min(400, hdr.width);
        const thumb = img.resize({ width: thumbW, quality: "good" }).toJPEG(48);
        return {
          seq: Number(hdr.seq),
          width: hdr.width,
          height: hdr.height,
          jpegBase64: jpeg.toString("base64"),
          thumbBase64: thumb.toString("base64"),
          tsMs: Date.now(),
        };
      }
    } catch {
      this.close();
    }
    return null;
  }

  private async readFromDesktopCapturer(): Promise<EncodedFrame | null> {
    try {
      const display = screen.getPrimaryDisplay();
      const dw = display.bounds.width;
      const dh = display.bounds.height;
      const longest = Math.max(dw, dh);
      const scale = longest > this.options.maxEdge ? this.options.maxEdge / longest : 1;
      const width = Math.max(2, Math.round(dw * scale));
      const height = Math.max(2, Math.round(dh * scale));
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height },
      });
      const src = sources[0];
      if (!src || src.thumbnail.isEmpty()) return null;
      const size = src.thumbnail.getSize();
      const jpeg = src.thumbnail.toJPEG(this.options.jpegQuality);
      this.fallbackSeq += 2;
      return {
        seq: this.fallbackSeq,
        width: size.width,
        height: size.height,
        jpegBase64: jpeg.toString("base64"),
        tsMs: Date.now(),
      };
    } catch {
      return null;
    }
  }

  async latest(): Promise<EncodedFrame | null> {
    const shm = this.readFromShm();
    if (shm) return shm;
    return this.readFromDesktopCapturer();
  }
}
