# ZXCVisuals

Статический сайт с функциями Vercel (Node.js), базой Supabase, оплатой WayForPay, подписанными ключами, кабинетом игрока и VIP-админкой.

## Настройка

1. Supabase -> SQL Editor: выполните целиком `supabase/schema.sql`. Скрипт подходит и для новой, и для старой базы, его можно запускать повторно.
2. Vercel -> Settings -> Environment Variables: задайте переменные из `.env.example` и сделайте Redeploy.
3. Supabase -> Authentication -> URL Configuration: добавьте `https://zxcvisuals-three.vercel.app/account.html` в Redirect URLs, иначе ссылка «Забыли пароль?» не откроет кабинет.
4. Проверьте `/api/status`: `accounts` и `payments` должны быть `true`.

Секреты хранятся только в переменных окружения. `SECRET_MASTER_KEY` должен соответствовать публичному ключу лаунчера, иначе сервер откажется выдавать ключи и принимать оплату.

## Оплата

Тарифы заданы в `PLANS` (`api/_lib.js`): 99 / 169 / 399 грн, витрина в рублях 250 / 420 / 990 ₽. При изменении обновите и цены в `index.html`.

В документации WayForPay основная валюта заказа — UAH, RUB там нет. Поэтому при выборе рублей покупатель видит цену в ₽, а списывается фиксированный эквивалент тарифа в гривнах. Выбранная валюта и цена сохраняются в заказе.

Демо-магазин WayForPay (`test_merch_n1`) заблокирован: его секрет опубликован, и с ним можно подделать подтверждение оплаты. Пока в `WAYFORPAY_MERCHANT` указан он, заказы и вебхуки отклоняются с кодом 503.

## API

| Путь | Назначение |
| --- | --- |
| `POST /api/create-payment` | создаёт заказ и возвращает подписанную форму WayForPay |
| `POST /api/webhook` | проверяет подпись, выдаёт ключ, при возврате денег отзывает его |
| `/api/payment-return` | возвращает покупателя на `/?order_id=...` |
| `GET /api/check-order?order_id=` | статус заказа и ключ |
| `GET /api/status` | данные для виджета статуса |
| `POST /api/license` | онлайн-проверка ключа для лаунчера |
| `/api/account/*` | `register`, `login`, `logout`, `me`, `claim`, `hwid-reset`, `forgot`, `set-password` |
| `/api/admin/*` | `login`, `logout`, `stats`, `search`, `issue`, `key` |

## Подключение лаунчера к онлайн-проверке

Сейчас лаунчер проверяет ключ офлайн: по подписи и записи в реестре. Чтобы блокировка, продление и сброс HWID действовали в игре, он должен отправлять `POST /api/license` с телом `{"key": "...", "hwid": "<64 hex из _hwid()>"}`. Успех: `{"ok": true, "tariff", "expires_at", "now"}`. Отказ: HTTP 403 и `code` из `not_found`, `revoked`, `expired`, `other_pc`.
