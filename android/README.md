# C.M.P Music — Android-приложение

Нативная оболочка (WebView на `https://cmp-music.vercel.app`) + фоновый плеер Media3 (ExoPlayer + MediaSessionService).

## Что внутри

- `MainActivity.java` — WebView во весь экран (edge-to-edge, тёмный фон `#060605`), JS-мост `window.CMPNative`, выбор файлов для загрузки треков, внешние ссылки открываются в браузере.
- `PlaybackService.java` — `MediaSessionService` с ExoPlayer и HLS: даёт уведомление в шторке, управление с экрана блокировки и продолжение воспроизведения в фоне / после сворачивания.
- Страница сама определяет `window.CMPNative` (`packages/player-core/src/webEngine.ts`) и переключает звук на нативный плеер; в обычном браузере работает как раньше (HTMLAudio + hls.js).

## Сборка

Нужны JDK 17 и Android SDK (platform 35, build-tools 35.0.0):

```bash
cd android
gradle assembleRelease
# APK: app/build/outputs/apk/release/app-release.apk
```

Ключ подписи по умолчанию: `app/keystore/cmp-release.jks` (alias `cmpkey`, пароль `cmpmusic2026`; в git не хранится). Пути/пароли можно переопределить переменными `CMP_KEYSTORE`, `CMP_STORE_PASS`, `CMP_KEY_ALIAS`, `CMP_KEY_PASS`.

GitHub Actions workflow `.github/workflows/build-apk.yml` собирает APK и при наличии секрета `ANDROID_KEYSTORE_BASE64` подписывает тем же ключом (плюс секреты `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`).

Адрес сайта задаётся в `app/build.gradle` (`BuildConfig.APP_URL`).
