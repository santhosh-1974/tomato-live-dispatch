export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Tomato Live Dispatch API",
    version: "1.0.0",
    description:
      "Order dispatch, payment verification, live SSE tracking, and grounded support API.",
  },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
      },
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message", "details"],
            properties: {
              code: { type: "string" },
              message: { type: "string" },
              details: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    field: { type: "string" },
                    message: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
      Order: {
        type: "object",
        required: ["id", "status", "total", "payment_status", "rider_id"],
        properties: {
          id: { type: "string", format: "uuid" },
          customer_id: { type: "string", format: "uuid" },
          restaurant_id: { type: "string", format: "uuid" },
          rider_id: { type: ["string", "null"], format: "uuid" },
          status: {
            type: "string",
            enum: ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"],
          },
          payment_status: { type: "string", enum: ["PENDING", "PAID"] },
          total: { type: "integer", description: "Server-computed total in paise" },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "qty", "price"],
              properties: {
                name: { type: "string" },
                qty: { type: "integer" },
                price: { type: "integer", description: "Unit price in paise" },
              },
            },
          },
          drop_lat: { type: ["number", "null"] },
          drop_lng: { type: ["number", "null"] },
          prep_minutes: { type: "integer" },
          refund_required: { type: "boolean" },
        },
      },
    },
  },
  paths: {
    "/health": {
      get: {
        summary: "Health check for Postgres and Redis",
        responses: {
          "200": { description: "Healthy" },
          "503": { description: "Degraded" },
        },
      },
    },
    "/api/auth/register": {
      post: {
        summary: "Register a customer account (ignores any role field in body)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "email", "password"],
                properties: {
                  name: { type: "string" },
                  email: { type: "string", format: "email" },
                  password: { type: "string", minLength: 8 },
                  lat: { type: "number" },
                  lng: { type: "number" },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Customer created with JWT token" },
          "400": { description: "Validation error" },
          "409": { description: "Email already exists" },
        },
      },
    },
    "/api/auth/login": {
      post: {
        summary: "Sign in and obtain JWT",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email", "password"],
                properties: {
                  email: { type: "string", format: "email" },
                  password: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Authenticated with token" },
          "401": { description: "Invalid credentials" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/api/auth/me": {
      get: {
        summary: "Get the currently authenticated user profile and role",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "Current user profile (id, name, email, role, lat, lng)" },
          "401": { description: "Unauthorized" },
          "404": { description: "User not found" },
        },
      },
    },
    "/api/restaurants": {
      get: {
        summary: "List restaurants available for ordering (id, name, lat, lng)",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "Restaurant directory" },
          "401": { description: "Unauthorized" },
        },
      },
    },
    "/api/orders": {
      get: {
        summary: "List orders visible to the authenticated actor",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "List of orders" },
          "401": { description: "Unauthorized" },
        },
      },
      post: {
        summary: "Create order with Idempotency-Key (customer only)",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["restaurant_id", "items"],
                properties: {
                  restaurant_id: { type: "string", format: "uuid" },
                  items: {
                    type: "array",
                    minItems: 1,
                    items: {
                      type: "object",
                      required: ["name", "qty", "price"],
                      properties: {
                        name: { type: "string" },
                        qty: { type: "integer", minimum: 1 },
                        price: { type: "integer", minimum: 1 },
                      },
                    },
                  },
                  drop: {
                    type: "object",
                    properties: {
                      lat: { type: "number" },
                      lng: { type: "number" },
                    },
                  },
                  prep_minutes: { type: "integer", minimum: 0, maximum: 180 },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Idempotent replay (header Idempotent-Replay: true)" },
          "201": { description: "Order created" },
          "400": { description: "Missing Idempotency-Key or invalid body" },
          "403": { description: "Forbidden" },
          "422": { description: "Idempotency-Key reused with different body" },
        },
      },
    },
    "/api/orders/{id}": {
      get: {
        summary: "Get order details (owner customer, restaurant, assigned rider, admin)",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": { description: "Order details" },
          "403": { description: "Forbidden (offered riders cannot read until assigned)" },
          "404": { description: "Order not found" },
        },
      },
    },
    "/api/orders/{id}/status": {
      post: {
        summary: "Transition order status via state machine",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["status"],
                properties: {
                  status: {
                    type: "string",
                    enum: ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"],
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Updated order" },
          "403": { description: "Wrong role or owner" },
          "409": { description: "Illegal transition" },
        },
      },
    },
    "/api/orders/{id}/track": {
      get: {
        summary: "SSE stream for order status, rider location, ETA, and 15s heartbeats",
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "access_token", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "text/event-stream" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/api/riders/{id}/location": {
      post: {
        summary: "Update rider live position in Redis GEO (self rider only)",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["lat", "lng"],
                properties: {
                  lat: { type: "number" },
                  lng: { type: "number" },
                },
              },
            },
          },
        },
        responses: {
          "204": { description: "Position updated" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/api/riders/{id}/offers": {
      get: {
        summary: "List active pending offers for rider",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": {
            description: "Pending offers",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    offers: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["offer_id", "order_id"],
                        properties: {
                          offer_id: { type: "string", format: "uuid" },
                          order_id: { type: "string", format: "uuid" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/riders/{id}/offers/{offerId}/accept": {
      post: {
        summary: "Accept a pending offer (idempotent repeat accept returns 200)",
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "offerId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Offer accepted and order assigned" },
          "403": { description: "Forbidden" },
          "409": { description: "OFFER_EXPIRED, OFFER_CONFLICT, or ORDER_NOT_AVAILABLE" },
        },
      },
    },
    "/api/payments/webhook": {
      post: {
        summary: "Signed payment provider webhook",
        parameters: [
          {
            name: "X-Signature",
            in: "header",
            required: true,
            schema: { type: "string" },
            description: "t=<unix seconds>,v1=<hex HMAC-SHA256(secret, '<t>.<raw body>')>",
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["id", "type", "data"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string", enum: ["payment.succeeded"] },
                  data: {
                    type: "object",
                    required: ["order_id", "amount"],
                    properties: {
                      order_id: { type: "string", format: "uuid" },
                      amount: { type: "integer" },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Processed or { duplicate: true }" },
          "400": { description: "Malformed header, stale timestamp (>300s), or invalid JSON" },
          "401": { description: "Invalid signature" },
          "422": { description: "Amount mismatch" },
        },
      },
    },
    "/api/support/ask": {
      post: {
        summary: "Ask about own order using server-side tool calls",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["question"],
                properties: {
                  question: { type: "string" },
                  order_id: { type: "string", format: "uuid" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Grounded answer, order_id, status, delay_reason, tools_used" },
          "403": { description: "Forbidden" },
          "404": { description: "Order not found" },
        },
      },
    },
    "/api/admin/delays": {
      get: {
        summary: "List active delayed orders with rule-based reason (admin only)",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "Delayed orders" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/api/admin/overview": {
      get: {
        summary: "Active orders with offer countdown expiry, delay reasons, and online riders (admin only)",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "Server time, active orders, and online riders from Redis GEO" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/api/admin/users": {
      post: {
        summary: "Create a rider or restaurant account (admin only)",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "email", "password", "role"],
                properties: {
                  name: { type: "string" },
                  email: { type: "string", format: "email" },
                  password: { type: "string", minLength: 8 },
                  role: { type: "string", enum: ["rider", "restaurant"] },
                  lat: { type: "number" },
                  lng: { type: "number" },
                  capacity: { type: "integer", minimum: 1, maximum: 20 },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Created rider or restaurant user" },
          "400": { description: "Validation error" },
          "403": { description: "Forbidden" },
          "409": { description: "Email already exists" },
        },
      },
    },
    "/api/eval/actors": {
      post: {
        summary: "Create evaluation actors when ENABLE_EVAL=true",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["riders", "restaurants", "customers", "near", "rider_capacity"],
                properties: {
                  riders: { type: "integer", minimum: 0 },
                  restaurants: { type: "integer", minimum: 0 },
                  customers: { type: "integer", minimum: 0 },
                  near: {
                    type: "object",
                    required: ["lat", "lng"],
                    properties: {
                      lat: { type: "number" },
                      lng: { type: "number" },
                    },
                  },
                  rider_capacity: { type: "integer", minimum: 1 },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Exact response: riders[{id,token,capacity}], restaurants[{id,token}], customers[{id,token}]",
          },
          "404": { description: "Disabled when ENABLE_EVAL is not true" },
        },
      },
    },
  },
} as const;
