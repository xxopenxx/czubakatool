# CzubakaTool

[Otwórz CzubakaTool na GitHub Pages](https://xxopenxx.github.io/czubakatool/). Edytor oraz konwertery wideo, audio, obrazów, dokumentów, e-booków i czcionek działają w przeglądarce. Na tej samej stronie są też narzędzia PDF, ZIP/GZIP oraz nagrywanie ekranu, kamery i mikrofonu.

W edytorze można przycinać, kadrować, obracać, odbijać i zmieniać rozmiar obrazu, dostosować prędkość i głośność oraz zapisać klatkę PNG. Obsługiwane formaty eksportu to MP4, WebM, MOV, GIF, MP3, WAV, M4A, FLAC i OGG. Osobne narzędzie łączy klipy wideo, skleja nagrania audio i podmienia ścieżkę dźwiękową filmu.

## Uruchomienie

Zainstaluj Node.js 24, FFmpeg (z `ffprobe`) oraz Python z pakietem `yt-dlp[default]`. Upewnij się, że polecenia `node`, `ffmpeg`, `ffprobe` i `yt-dlp` są dostępne w PATH.

```sh
python -m pip install -U 'yt-dlp[default]'
node server.mjs
```

Otwórz [http://localhost:3000](http://localhost:3000). Serwer na komputerze obsługuje zakładkę YouTube. Trimmer nie wysyła plików do serwera. Możesz pobierać pojedyncze filmy do 20 minut i 150 MB. Używaj linków do materiałów, do których masz uprawnienia. Jakość wideo oznacza maksymalną rozdzielczość źródła w dostępnym formacie MP4.

Żeby użyć pobierania w publicznym interfejsie GitHub Pages i wykonać pobieranie na swoim komputerze, uruchom serwer z dozwolonym adresem strony. W PowerShellu wpisz:

```powershell
$env:CUTROOM_ALLOWED_ORIGINS = 'https://xxopenxx.github.io'
node server.mjs
```

W zakładce YouTube kliknij „Połącz z lokalnym CzubakaTool” i zezwól przeglądarce na połączenie, jeśli o to poprosi. Możesz też otworzyć pełny interfejs bezpośrednio pod adresem lokalnego serwera.

## Hosting

GitHub Pages publikuje katalog `public/` z workflow `Publish CzubakaTool`. Edytor lokalnych plików działa w tej wersji samodzielnie. Do obsługi YouTube uruchom kontener z repozytorium na hoście z działającym dostępem do YouTube. Kontener może serwować cały CzubakaTool pod jednym adresem.

```sh
docker build -t czubakatool .
docker run --rm -p 127.0.0.1:3000:3000 czubakatool
```

Gdy GitHub Pages i API mają osobne adresy, dodaj zmienną GitHub Actions `CUTROOM_API_URL`, np. `https://api.example.com/api/`. Ustaw na serwerze `CUTROOM_ALLOWED_ORIGINS=https://xxopenxx.github.io` i ponownie uruchom workflow Pages. Przetestuj pobieranie filmu z adresu IP hosta. Dostęp do samej strony YouTube nie sprawdza dostępu do strumienia multimediów.

## Komponenty zewnętrzne

- [Instrument Sans 5.3.1](https://www.npmjs.com/package/@fontsource-variable/instrument-sans/v/5.3.1), licencja SIL OFL w `public/font-license.txt`.
- FFmpeg działa w WebAssembly. Zależności [@ffmpeg/ffmpeg 0.12.15](https://www.npmjs.com/package/@ffmpeg/ffmpeg/v/0.12.15) i [@ffmpeg/core 0.12.10](https://www.npmjs.com/package/@ffmpeg/core/v/0.12.10) mają licencje w `public/vendor/`. Kod i skrypty kompilacji są w [repozytorium ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). Rdzeń podzielono na dwie części, które przeglądarka łączy przed uruchomieniem.
- Do PDF używane są pdf-lib, PDF.js i fflate. Archiwa i pakiety dokumentów obsługuje zip.js. Czcionki WOFF2 obsługuje woff2-encoder. Dołączone licencje są w `public/vendor/`.
