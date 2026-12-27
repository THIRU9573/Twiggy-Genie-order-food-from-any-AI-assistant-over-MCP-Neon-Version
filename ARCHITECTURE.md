# Twiggy Genie architecture

The browser streams chat events from Express. The planner calls the same authenticated commerce tools available to external clients over MCP. REST, chat, and MCP share the commerce service and validation schemas. The browser renders dynamic content with text nodes.

- **Catalog.** The seed command imports restaurant, dish, and evaluation records into Postgres without modifying IDs. The service loads the Postgres catalog when seeded and uses the bundled JSON for local or unseeded databases. It drops restaurant descriptions before catalog data reaches the planner or tools. Search filters dishes by restaurant availability, location, cuisine, rating, profile, price, spice, and ETA.
- **ETA.** Prep time plus travel time. Travel has a three-minute base and 2.4 minutes per kilometer of straight-line distance from delivery coordinates. If coordinates are omitted, the city center provides a coarse estimate. The app does not geocode street addresses or account for live traffic.
- **Authentication and storage.** SQLite is the local default. With `DATABASE_URL`, the service stores profiles, hashed bearer tokens, carts, confirmations, chat state, and order snapshots in a dedicated Postgres schema. All writes are scoped to the authenticated user. Postgres locks that account's row while mutating its cart or order, so concurrent checkout requests serialize across app instances.
- **Guardrails.** The service combines profile restrictions with request restrictions and checks them at cart mutation, preview, and checkout. Cart restrictions persist in SQLite, including across REST and MCP calls that omit a previously stated limit. Starting a new cart with an explicit budget or ETA can replace that limit. The profile budget is a default ranking preference. The service blocks closed or out-of-city restaurants on ordering operations. The catalog records allergens, supplemented by conservative name-based checks for a few explicit ingredients. Genie declines an explicitly excluded ingredient it cannot verify. Dataset labels do not model kitchen cross-contact.
- **Confirmation.** Genie asks for an affirmative chat turn only after showing a preview. Preview IDs are bound to the user and cart revision, expire after five minutes, and are consumed atomically. A preview above ₹2,000 first returns a checkout challenge and needs a second explicit Genie approval. External MCP clients are responsible for collecting user approval before submitting the ID and high-value acknowledgment.
- **Simulator.** Elapsed time advances orders from placed to delivered, 30 seconds per stage. Since status is derived from the stored timestamp, it survives process restarts. Cancellation is available before the order goes out for delivery. The SSE tracking stream pushes status changes into the browser.
- **Preference memory.** Genie asks the MCP order tool for a favorite when the user asks for their usual. The service counts repeated dishes across up to 30 delivered orders for that user, skips closed restaurants and dietary conflicts, and breaks ties in favor of more recent orders. A suggestion leaves the cart untouched.
- **Planner.** A local intent parser recognizes catalog dish names and common ordering expressions, extracts dietary, budget, spice, time, and quantity constraints, and ranks matching results. Ambiguous requests get one follow-up question. The database stores recent recommendations and pending confirmations. A short per-user lease prevents simultaneous chat turns from overwriting that state.

## Request flow

```mermaid
flowchart LR
    Web[Genie web app] -->|Chat and order SSE| Express[Express HTTP server]
    Client[External MCP client] -->|Bearer token and Streamable HTTP| Express
    Express --> REST[Commerce API]
    Express --> Planner[Genie planner]
    Express --> MCP[MCP tool handlers]
    Planner --> MCP
    REST --> Commerce[Commerce service]
    MCP --> Commerce
    Commerce --> Catalog[Catalog snapshot]
    Commerce --> DB[(SQLite or Neon Postgres)]
```

## Data model

Each account owns its sessions, cart, previews, and orders. The catalog is read-only in normal app traffic. Postgres stores the imported records in `catalog_restaurants`, `catalog_dishes`, and `evaluation_intents`.

| Store | Key fields and relationships |
| --- | --- |
| `users` | User ID, optional email, salted password hash, and profile with delivery city, address, diet, allergens, and budget |
| `sessions` | Hash of the bearer token, user ID, and expiry |
| `carts` | One row per user, with dish IDs, quantities, cart limits, and revision |
| `previews` | Confirmation ID, user ID, cart revision, expiry, and high-total challenge state |
| `orders` | Order ID, user ID, placement timestamp, cart and delivery snapshot, and cancellation flag |
| `chat_states` | User ID, serialized chat context, and an expiring lease |

## Trade-offs

- SQLite makes local setup simple. Neon adds a network dependency but shares persistent state across deployment instances.
- The deterministic planner keeps model cost at zero and avoids treating restaurant copy as instructions. It supports fewer phrasings than a general-purpose language model.
- The simulator derives status from elapsed time. This makes tests repeatable and avoids a background worker. It does not model live restaurant or courier activity.
