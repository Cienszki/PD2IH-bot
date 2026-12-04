# PD2IH – Dota 2 Inhouse Discord Bot

Zbiorczy bot Discord do różnych funkcji społeczności (dawniej Party Finder).

## Funkcje

### Party Finder (`/party`)
Ogłoszenia "LFG" dla Dota 2.
- Wybór trybu: Ranked, Normal, Battlecup, Low prio.
- Automatyczny wątek dla każdej grupy, powiązany z ogłoszeniem.
- Auto-cleanup: ostrzeżenie po 25 min, wygaśnięcie po 30 min (reset przez "Przedłuż" lub przebywanie na wybranym kanale głosowym).
- Wątki usuwane 24 h po zamknięciu ogłoszenia.

### Oracle (`/podsumowanie`)
Podsumowanie czatu generowane przez Gemini (opcje: liczba dni, kanał, styl, użytkownik). Dodatkowo bot odpowiada z sensem na @mention na śledzonych kanałach, na podstawie ostatnich ~25 wiadomości. Pytania o przeszłość ("pamiętasz jak miesiąc temu...") rozpoznaje automatycznie i przeszukuje historię bieżącego kanału w SQLite. Bot zapisuje wiadomości z kanałów z `ALLOWED_CHANNELS` do lokalnej bazy SQLite (`chat_history.db`).

### Feedback (`/feedback`)
Embed z przyciskiem "Napisz do nas" → formularz (max 1000 znaków). Zgłoszenie trafia na prywatny kanał administratorski jako wątek z oznaczeniem adminów.

### Dotacje (`/dotacje`)
Embed z rankingiem TOP 10 darczyńców z Tipply i przyciskiem do strony wpłat. Komenda tylko dla administracji (uprawnienie "Zarządzanie serwerem").
- Bot pobiera ostatnie wpłaty z widżetu Tipply (`TIPPLY_LAST_URL`) i zapisuje je w lokalnej bazie SQLite (`donations.db`). Każda wpłata liczy się raz, nawet jeśli pobierze się ją wielokrotnie.
- Ranking = saldo początkowe (wpisane w `donations.js`, tabela `donor_baseline`) + wpłaty z Tipply. Wpłaty sumowane są po nicku (bez rozróżniania wielkości liter i nadmiarowych spacji); inny nick to inna osoba.
- Embed odświeża się sam co godzinę (pierwszy raz ~30 s po starcie bota) i jest edytowany tylko, gdy ranking się zmienił. Ponowne `/dotacje` wysyła nowy embed i usuwa poprzedni. Po usunięciu wiadomości z rankingiem odświeżanie staje do następnego `/dotacje`.
- **Pierwsze uruchomienie:** jeśli salda początkowe już obejmują wpłaty widoczne teraz na Tipply, ustaw `DONATIONS_SKIP_EXISTING=1` przed pierwszym `/dotacje`. Wtedy pierwsza pobrana paczka zostanie zapisana bez wliczania, a liczyć się będą tylko kolejne wpłaty.
- Bot potrzebuje na kanale uprawnień: wysyłanie wiadomości, osadzanie linków, załączanie plików.

## Konfiguracja (`.env`)

| Zmienna | Opis |
| --- | --- |
| `TOKEN`, `CLIENT_ID`, `GUILD_ID` | Dane aplikacji Discord |
| `GEMINI_API_KEY` | Klucz Gemini (Oracle) |
| `ALLOWED_CHANNELS` | ID kanałów śledzonych przez Oracle, po przecinku |
| `GEMINI_MODEL` | Opcjonalnie, domyślnie `gemini-3.5-flash` |
| `FEEDBACK_CHANNEL_ID` | Opcjonalnie, nadpisuje domyślny kanał feedbacku |
| `TIPPLY_LAST_URL` | Pełny URL widżetu "ostatnie wpłaty" z Tipply (zawiera sekretne ID, nie udostępniaj). Wymagany dla `/dotacje` |
| `DONATIONS_LIMIT` | Opcjonalnie, ile ostatnich wpłat pobierać, domyślnie `100` |
| `DONATIONS_SKIP_EXISTING` | Opcjonalnie, `1` = przy pierwszym pobraniu nie wliczaj wpłat już widocznych na Tipply |
| `DONATIONS_FRIEND_ROLE_ID` | Opcjonalnie, ID roli "Przyjaciel PD2IH" do wzmianki w embedzie (bez niej zwykły tekst) |
| `DONATIONS_THUMBNAIL_URL` | Opcjonalnie, adres `https://` miniaturki w embedzie (np. Aegis) |

Wymagania: Node.js ≥ 22.13 (wbudowany `node:sqlite`) oraz włączony **Message Content Intent** w Developer Portal.
