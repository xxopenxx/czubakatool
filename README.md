# Cutroom

Przytnij materiał w przeglądarce albo pobierz film z YouTube i otwórz go w tym samym edytorze. Eksport to MP4 z wideo lub MP3 z dźwiękiem. Pliki otwierane z dysku są przetwarzane lokalnie w przeglądarce.

## Uruchomienie

Zainstaluj Node.js 24, FFmpeg (z `ffprobe`) oraz Python z pakietem `yt-dlp[default]`. Upewnij się, że polecenia `node`, `ffmpeg`, `ffprobe` i `yt-dlp` są dostępne w PATH.

```sh
python -m pip install -U 'yt-dlp[default]'
node server.mjs
```

Otwórz [http://localhost:3000](http://localhost:3000). Serwer na komputerze obsługuje zakładkę YouTube. Trimmer nie wysyła plików do serwera. Możesz pobierać pojedyncze filmy do 20 minut i 150 MB. Używaj linków do materiałów, do których masz uprawnienia. Jakość wideo oznacza maksymalną rozdzielczość źródła w dostępnym formacie MP4.

## Hosting

GitHub Pages publikuje katalog `public/` z workflow `Publish Cutroom`. Edytor lokalnych plików działa w tej wersji samodzielnie. Do obsługi YouTube uruchom kontener z repozytorium na hoście z działającym dostępem do YouTube. Kontener może serwować cały Cutroom pod jednym adresem.

```sh
docker build -t cutroom .
docker run --rm -p 127.0.0.1:3000:3000 cutroom
```

Gdy GitHub Pages i API mają osobne adresy, dodaj zmienną GitHub Actions `CUTROOM_API_URL`, np. `https://api.example.com/api/`. Ustaw na serwerze `CUTROOM_ALLOWED_ORIGINS=https://xxopenxx.github.io` i ponownie uruchom workflow Pages. Przetestuj pobieranie filmu z adresu IP hosta. Dostęp do samej strony YouTube nie sprawdza dostępu do strumienia multimediów.

## Komponenty zewnętrzne

- [Instrument Sans 5.3.1](https://www.npmjs.com/package/@fontsource-variable/instrument-sans/v/5.3.1), licencja SIL OFL w `public/font-license.txt`.
- FFmpeg działa w WebAssembly. Zależności [@ffmpeg/ffmpeg 0.12.15](https://www.npmjs.com/package/@ffmpeg/ffmpeg/v/0.12.15) i [@ffmpeg/core 0.12.10](https://www.npmjs.com/package/@ffmpeg/core/v/0.12.10) mają licencje w `public/vendor/`. Kod i skrypty kompilacji są w [repozytorium ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). Rdzeń podzielono na dwie części, które przeglądarka łączy przed uruchomieniem.
