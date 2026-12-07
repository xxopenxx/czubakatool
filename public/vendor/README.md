# FFmpeg WebAssembly assets

The browser loads these files on the first export. All runtime URLs are resolved relative to the module hosting them.

- `@ffmpeg/ffmpeg@0.12.15` exports the worker client. The JavaScript files are verbatim from the package's `dist/esm` directory and are MIT licensed.
- `@ffmpeg/core@0.12.10` supplies the GPL-2.0-or-later single-thread core. The JavaScript is verbatim ESM. The two numbered binary files are successive byte ranges of `ffmpeg-core.wasm`, split at 16,777,216 bytes to fit static hosts with a 25 MiB per-file cap. The application concatenates the ranges in order as a browser Blob.

The npm tarballs were verified against these npm registry integrity values:

| Package | SHA-512 integrity |
| --- | --- |
| `@ffmpeg/ffmpeg@0.12.15` | `sha512-1C8Obr4GsN3xw+/1Ww6PFM84wSQAGsdoTuTWPOj2OizsRDLT4CXTaVjPhkw6ARyDus1B9X/L2LiXHqYYsGnRFw==` |
| `@ffmpeg/core@0.12.10` | `sha512-dzNplnn2Nxle2c2i2rrDhqcB19q9cglCkWnoMTDN9Q9l3PvdjZWd1HfSPjCNWc/p8Q3CT+Es9fWOR0UhAeYQZA==` |

The reassembled WASM has SHA-256 `9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7`. The [upstream core build recipe](https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v0.12.10/Dockerfile) identifies FFmpeg n5.1.4 and the bundled libraries and build scripts. The core's GPL license text is included. When publishing binaries, arrange for the corresponding source to be available under the GPL.
