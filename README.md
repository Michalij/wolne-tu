# Wolne tu?

Apka na Androida, która pokazuje wolne miejsca w bezpośrednich pociągach PKP Intercity. Gdy nie ma jednego miejsca na całą trasę, układa plan z przesiadkami między wagonami.

Projekt nieoficjalny, niezwiązany z Koleo ani PKP Intercity. Korzysta z nieudokumentowanego API Koleo, które może się w każdej chwili zmienić.

## Funkcje
- 1–4 osoby, opcjonalnie 1 klasa
- ceny za całą trasę i za odcinki, rezerwacja odcinka (płatność wyłącznie w Koleo)
- plan zapisany na drogę (działa bez zasięgu) z przypomnieniem przed przesiadką
- obserwowanie pociągu i powiadomienie, gdy zwolni się miejsce
- ulubione trasy
- „Jestem już w pociągu”: pociągi w trasie i miejsca od następnej stacji (lub wybranej ręcznie)

## Instalacja
Pobierz `wolne-tu.apk` z [najnowszego wydania](https://github.com/Michalij/wolne-tu/releases/latest) i otwórz na telefonie (Android poprosi o zgodę na instalację spoza sklepu).

Mapy miejsc wymagają konta Koleo. Apka nie zapisuje hasła, tylko tokeny, i trzyma je na telefonie.

## Budowanie
`npm ci && npm test`. APK buduje GitHub Actions po wypchnięciu taga `v*`; klucz podpisu w sekrecie `DEBUG_KEYSTORE` (base64).

## Podziękowania
Układanie miejsc i obsługa API na podstawie [kolej-mcp](https://github.com/Rei-x/kolej-mcp) (MIT, © 2026 Rei-x), licencja w `www/LICENSE-kolej-mcp.txt`. Czcionki Barlow na licencji z `www/fonts/LICENSE.txt`.
