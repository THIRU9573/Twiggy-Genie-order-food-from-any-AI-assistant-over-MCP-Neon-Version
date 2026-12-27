# Twiggy Genie

Twiggy Genie is a simulated food-delivery app with a commerce API, a Streamable HTTP MCP server, and a web chat. It uses the supplied catalog of 120 restaurants and 3,000 dishes across six cities. Genie uses a deterministic language planner and requires no model API key.

## Run locally

Use Node.js 22.13 or newer.

```powershell
Copy-Item .env.example .env
npm ci
npm start
```

On macOS or Linux, use `cp .env.example .env` for the first command. `npm start` loads `.env` and then `.env.local` if they exist. Neon CLI puts its connection string in the ignored `.env.local`. Variables supplied by your shell or hosting provider take precedence.

Open [Twiggy Genie](http://127.0.0.1:3000). Create an account or choose **Try demo**. Try “Something spicy under ₹300 in 30 minutes, no peanuts, I’m vegetarian.” Check the live cart, expand **Tool activity**, and reply “yes” to place the simulated order. “Make it two,” “swap the paneer for something less spicy,” “track my order,” and “cancel my order” are supported. After an order is delivered, ask “What is my usual?” to get a suggestion from your own order history.

Try “suggest anything good under 300” or “list best dishes” to see up to three options without editing the cart. Click a preview button or reply with the option number to see it in the cart before confirming. You can browse a supported city by asking “anything in Hyderabad.” Checkout still uses the city on your delivery profile.

Open **Profile** to review the email and delivery address on your account. Open **Orders** and select an order to see its status, saved delivery address, items, and total.

## Configuration and test access

| Variable | Local default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Network interface for the local Node server |
| `PORT` | `3000` | HTTP listener port |
| `DB_PATH` | `.local/twiggy.sqlite` | SQLite file location |
| `DATABASE_URL` | Unset | Neon/Postgres connection string. Overrides the SQLite backend when present |
| `ENABLE_EVAL_TOKEN` | `1` | Set to `0` to disable demo accounts and evaluation tokens |
| `MCP_ALLOWED_ORIGIN` | Unset | Exact allowed origin for browser requests sent directly to MCP |

The tracked [`.env.example`](.env.example) contains development defaults. Put any credentials in a local `.env` or your host’s environment settings. The application requires no LLM keys. The demo and MCP bearer tokens are generated at runtime.

- **Demo access:** Choose **Sign in → Try demo**, then select a city and dietary preferences. No email or password is needed.
- **Test sign-up and login:** Create an account with an address and a test email you control, and choose a password of at least eight characters. Sign out, then use the same credentials to sign back in. There are no shared login credentials.
- **MCP test access:** Generate a fresh evaluator bearer token using the command below when demo mode is enabled.

## Connect an MCP client

Create a fresh evaluator account and copy the returned token. This example uses PowerShell.

```powershell
$profile = @{diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500}
$testToken = (Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:3000/api/eval/token' -ContentType 'application/json' -Body ($profile | ConvertTo-Json)).token
```

In MCP Inspector or another client that supports custom headers, use **Streamable HTTP**, URL `http://127.0.0.1:3000/mcp`, and header `Authorization: Bearer <token>`. On a deployed instance, use its HTTPS origin. Clients that require OAuth discovery need a compatible bearer-token configuration or an authentication bridge. The [MCP Inspector CLI](https://github.com/modelcontextprotocol/inspector/blob/main/clients/cli/README.md) can also list the tools and call the menu endpoint.

| Tool | Common arguments |
| --- | --- |
| `search_restaurants` | `query`, `city` (browse only), `cuisine`, `restaurant`, `diet`, `allergens`, `min_rating`, `max_price`, `max_eta`, `min_spice` |
| `get_menu` | `restaurant_id`, optional dietary and search limits |
| `add_to_cart` | `dish_id`, `quantity`, optional `mode` or `replace_dish_id` |
| `view_cart` | No arguments |
| `preview_order` | Optional hard `max_total`, `max_eta`, `diet`, `allergens` |
| `place_order` | `confirmation_id`, optional `confirm_high_total` after the second approval |
| `track_order` | Optional `order_id` for a specific order, or `usual: true` to find a favorite from delivered orders |
| `cancel_order` | Optional `order_id` to select a specific order |

For a manual smoke test, view menu `R001`, add one `D0001` with the sample profile, call `preview_order`, verify the cart, and pass the returned `confirmation_id` to `place_order` only after user approval. A cart edit invalidates the ID.

Explicit cart budget and ETA limits persist across quantity edits and preview calls. Start a new cart with `mode: "replace_cart"` and an explicit new limit when the user changes the budget or delivery deadline. Genie asks for a different dish when it cannot identify the requested dish and declines orders with explicitly excluded ingredients it cannot verify.

## Commerce API

The JSON endpoints use the same logic and bearer token as MCP. Public endpoints are `GET /api/health`, `GET /api/options`, and `POST /api/signup`, `/api/login`, and `/api/eval/token`. Signup accepts `{ email, password, profile }`, where the profile includes `address`, `city`, `diet`, `allergens`, and `budget`. Login accepts `{ email, password }`. Profiles can also supply address coordinates as `coordinates: { lat, lng }` for ETA calculations.

Authenticated routes include `GET /api/profile`, `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET|POST /api/cart`, `POST /api/orders/preview`, `GET|POST /api/orders`, `GET /api/orders/:id`, and `POST /api/orders/:id/cancel`. Order history accepts `limit` and `offset` and returns only the caller’s orders. `POST /api/chat` streams the chat and tool events. `GET /api/orders/:id/live` streams order updates.

## Tests and evals

```sh
npm test
npm run eval
```

Integration tests use the official MCP SDK client to verify authentication, typed tools, dietary and location filtering, distance-based ETA, isolation, confirmation expiry and replay protection, high-total checkout, lifecycle, multi-turn chat, and live SSE and favorite suggestions. The browser demo was also exercised from a food suggestion through the cart preview, confirmation, and order status.

The eval sends all 40 supplied intents through the chat HTTP endpoint and verifies the resulting cart and order using an independent MCP client. A local run passed **34/40** with **0 observed constraint violations**, **2.67 average Genie tool calls**, **61.7 ms average local latency**, and **$0 model cost**. Local latency varies. The script prints failed cases and exits nonzero when any intent misses its expected outcome.

Catalog gaps explain the six misses. Pune has no paneer biryani (intent 5), and R007 is listed as “Dosa Junction 7” rather than the requested “Spice House 7” (intent 6). Delhi and Pune have no chicken biryani (15 and 29), and the allergen-filtered catalog has no desserts under the requested price in Mumbai and Hyderabad (20 and 34). Genie reports the unavailable match and asks whether the user wants to try another dish or restaurant. The integration suite checks the high-value confirmation with an available Bengaluru order totaling ₹3,430.

## Feature status

| Scope | Status |
| --- | --- |
| M1–M3 | Account and profile, commerce API, and eight authenticated MCP tools implemented and tested locally |
| M4–M5 | Multi-turn ordering, approval, diet and allergen checks, budget limits, and injection handling tested locally |
| M6 | All 40 supplied scenarios evaluated, with 34 matching the expected outcomes |
| G1–G3 | Streaming tool trace, delivered-order preferences, and live status updates implemented and tested locally |
| Public deployment | Pending. This branch supports Neon/Postgres for shared storage |

## AI usage log

Codex assisted with implementing the app, diagnosing chat and checkout bugs, adding tests, and writing documentation. Genie itself uses a deterministic parser over the supplied catalog. The test and evaluation commands above reproduce the reported checks.

## Deployment

### Neon and Vercel

Connect Neon in the Vercel dashboard and set `DATABASE_URL` to the pooled connection string in the deployment environment. The app creates its own `twiggy_genie` schema on first use. Existing SQLite accounts and orders remain in the original local database. Set `ENABLE_EVAL_TOKEN=1` on a judging deployment if evaluator access is required, and set it to `0` for registered-account mode.

From a checkout with Neon credentials in the ignored `.env.local`, run `npm run seed:neon` to populate the schema from the three JSON files. It imports 120 restaurants, 3,000 dishes, and 40 evaluation intents in one transaction and verifies each stored record. Running it again leaves matching records in place. The CSV files mirror the JSON catalog. Restart the app after importing so it loads the new catalog snapshot.

Import this branch in Vercel as an Express project. After deploying, verify `/api/health`, sign-in, chat confirmation, and the bearer-authenticated `/mcp` endpoint.

The default test suite uses SQLite. To run the cross-instance integration check against a disposable Postgres database, set `TWIGGY_POSTGRES_TEST_URL` in your shell and run `node --test test/postgres.test.js`. This check creates simulated test accounts and orders.

### Node with SQLite

Run `npm ci` and `npm start` on a Node host behind an HTTPS reverse proxy. Use one application instance and put `DB_PATH` on a persistent volume. The default database is `.local/twiggy.sqlite`. `PORT` defaults to 3000 and `HOST` defaults to `127.0.0.1`. Set `HOST=0.0.0.0` on platforms that route requests from a separate proxy container. Disable proxy buffering for SSE routes. Configure `MCP_ALLOWED_ORIGIN` only if a particular browser origin must access MCP directly. Server-side clients normally omit the Origin header.

Keep `ENABLE_EVAL_TOKEN` enabled for a dedicated judging environment. Set it to `0` for an instance that should allow only registered accounts. The order simulator does not contact restaurants, process payments, or arrange delivery. See [ARCHITECTURE.md](ARCHITECTURE.md) for design details.
