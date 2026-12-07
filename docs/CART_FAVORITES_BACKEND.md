# Cart & Favorites Backend

Owner: Nairith · Code: `src/cart`, `src/favorites`, `src/shopping`

## Setup
Apply `supabase/migrations/006_cart_and_favorites.sql` in Supabase (after 001-005). No new env vars.

## Key rules
- Server-authoritative: DB stores only product ids + quantity; prices/stock/totals come from live `products`.
- Customer only (`@Roles('CUSTOMER')`); customer id from token, never from the request.
- Favorites = products only (no services/boutiques yet). Duplicates blocked by composite PKs.

## Endpoints
| Cart `/api/v1/customer/cart` | |
|---|---|
| `GET /` | Cart + `summary` totals + `pricing` + `canCheckout` |
| `PATCH /` | `{ fulfillment?, notes? }` |
| `DELETE /` | Clear cart (keeps saved-for-later) |
| `POST /items`, `POST /items/batch` | Add `{ productId, quantity?, petId? }` |
| `PATCH /items/:productId` | `{ quantity?, petId?, savedForLater? }` |
| `DELETE /items/:productId` | Remove |
| `POST /coupon`, `DELETE /coupon` | Apply `{ code }` / remove |

| Favorites `/api/v1/customer/favorites` | |
|---|---|
| `GET /`, `GET /ids`, `GET /status?productIds=a,b`, `GET /:productId` | List / ids / status |
| `PUT /:productId`, `DELETE /:productId`, `POST /:productId/toggle` | Add / remove / toggle |

Public: `GET /api/v1/shopping/pricing` (fee and tax rules for guests).

Errors include a `code`, e.g. `PRODUCT_NOT_FOUND`, `OUT_OF_STOCK`, `QUANTITY_EXCEEDS_STOCK`, `NOT_A_PRODUCT`, `COUPON_*`.

## Business rules (pending team confirmation: edit `src/cart/cart.config.ts`)
Courier $4.99/order, free at subtotal ≥ $45 · Pickup free · Packaging $1.50 · Tax 8% of (subtotal − discount) · Qty 1-10 and ≤ stock · Coupons `PETLOVE10` (10%), `WELCOME5` ($5).

## Notes for the team
- `products.service.ts`: only added read-only `findShoppable()`. `schema.ts`: only added tables.
- Thorn's `/customer/shopping` blob is unchanged; the frontend now uses it only for followed boutiques and `privateWishlist`.
- Not built yet: orders/checkout, stock reservation, coupon admin, pet profiles.

## Tests
`npm test` (pricing) · `npm run test:e2e` (incl. `test/cart-favorites.e2e-spec.ts`).
Optional Postgres run: `CART_TEST_DATABASE_URL=<throwaway db>`. Never point it at the shared DB.
