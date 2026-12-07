
"use strict";

const express = require("express");
const request = require("supertest");

// ============================================================
// MOCK AUTHENTICATION MIDDLEWARE
// ============================================================

// This authentication mock is ONLY for unit tests.
// Production still uses the real JWT middleware.

jest.mock("../../middleware/auth.middleware", () => {
    return jest.fn((req, res, next) => {
        const testUsers = {
            "Bearer unit-admin": {
                userId: 101,
                role: "Admin"
            },

            "Bearer unit-pharmacist": {
                userId: 102,
                role: "Pharmacist"
            },

            "Bearer unit-customer": {
                userId: 103,
                role: "Customer"
            }
        };

        const user = testUsers[
            req.headers.authorization
        ];

        if (!user) {
            return res.status(401).json({
                status: 401,
                success: false,
                message: "Access token is required.",
                data: null
            });
        }

        req.user = { ...user };

        return next();
    });
});

// ============================================================
// MOCK CHAT CONTROLLERS
// ============================================================

// Each mocked controller returns its function name.
// This allows us to verify Express route mapping
// without calling the chat service or MongoDB.

jest.mock("../../controllers/chat.controller", () => {
    const names = [
        "listAdminConversations",
        "createAdminConversation",
        "getAdminConversation",
        "renameAdminConversation",
        "deleteAdminConversation",
        "listAdminMessages",
        "sendAdminMessage",

        "openDailySession",
        "listDailyMessages",
        "sendDailyMessage",
        "clearDailyChat"
    ];

    const controllers = {};

    for (const name of names) {
        controllers[name] = jest.fn((req, res) => {
            return res.status(200).json({
                handler: name,
                userId: req.user.userId,
                role: req.user.role,
                conversationId: req.params.id || null
            });
        });
    }

    return controllers;
});

// ============================================================
// IMPORT THE ACTUAL CHAT ROUTER
// ============================================================

const chatRouter = require(
    "../../routes/chat.routes"
);

const chatController = require(
    "../../controllers/chat.controller"
);

const authenticate = require(
    "../../middleware/auth.middleware"
);

// ============================================================
// TEST CONSTANTS
// ============================================================

const CONVERSATION_ID =
    "507f1f77bcf86cd799439011";

const ADMIN_TOKEN = "Bearer unit-admin";

const PHARMACIST_TOKEN =
    "Bearer unit-pharmacist";

const CUSTOMER_TOKEN =
    "Bearer unit-customer";

// ============================================================
// APPROVED CHAT API ROUTES
// ============================================================

const adminRoutes = [
    {
        method: "get",
        path: "/chat/admin/conversations",
        handler: "listAdminConversations"
    },
    {
        method: "post",
        path: "/chat/admin/conversations",
        handler: "createAdminConversation"
    },
    {
        method: "get",
        path: `/chat/admin/conversations/${CONVERSATION_ID}`,
        handler: "getAdminConversation"
    },
    {
        method: "patch",
        path: `/chat/admin/conversations/${CONVERSATION_ID}`,
        handler: "renameAdminConversation"
    },
    {
        method: "delete",
        path: `/chat/admin/conversations/${CONVERSATION_ID}`,
        handler: "deleteAdminConversation"
    },
    {
        method: "get",
        path: `/chat/admin/conversations/${CONVERSATION_ID}/messages`,
        handler: "listAdminMessages"
    },
    {
        method: "post",
        path: `/chat/admin/conversations/${CONVERSATION_ID}/messages`,
        handler: "sendAdminMessage"
    }
];

const dailyRoutes = [
    {
        method: "post",
        path: "/chat/daily/session",
        handler: "openDailySession"
    },
    {
        method: "get",
        path: `/chat/daily/session/${CONVERSATION_ID}/messages`,
        handler: "listDailyMessages"
    },
    {
        method: "post",
        path: `/chat/daily/session/${CONVERSATION_ID}/messages`,
        handler: "sendDailyMessage"
    },
    {
        method: "delete",
        path: `/chat/daily/session/${CONVERSATION_ID}/messages`,
        handler: "clearDailyChat"
    }
];

// ============================================================
// TEST HELPERS
// ============================================================

function createTestApp() {
    const app = express();

    app.use(express.json());

    // Mount the real chat router.
    app.use("/chat", chatRouter);

    // Isolated 404 handler.
    app.use((req, res) => {
        res.status(404).json({
            status: 404,
            message: "Test endpoint not found"
        });
    });

    return app;
}

function expectNoControllerCalled() {
    for (
        const controller of Object.values(chatController)
    ) {
        expect(controller)
            .not.toHaveBeenCalled();
    }
}

// ============================================================
// CHAT ROUTES UNIT TESTS
// ============================================================

describe("Chat Routes Unit Tests", () => {

    let app;

    beforeEach(() => {
        jest.clearAllMocks();

        app = createTestApp();
    });

    // ========================================================
    // 1. ROUTER STRUCTURE
    // ========================================================

    describe("Router registration", () => {

        test("exports an Express router", () => {
            expect(typeof chatRouter)
                .toBe("function");

            expect(Array.isArray(chatRouter.stack))
                .toBe(true);
        });

        test("registers 7 Admin and 4 daily endpoints", () => {
            const groups = chatRouter.stack.filter(
                layer =>
                    layer.handle &&
                    Array.isArray(layer.handle.stack)
            );

            expect(groups).toHaveLength(2);

            const countEndpoints = router => {
                return router.stack.reduce(
                    (total, layer) => {
                        if (!layer.route) {
                            return total;
                        }

                        return total +
                            Object.keys(
                                layer.route.methods
                            ).length;
                    },
                    0
                );
            };

            expect(
                countEndpoints(groups[0].handle)
            ).toBe(7);

            expect(
                countEndpoints(groups[1].handle)
            ).toBe(4);
        });

    });

    // ========================================================
    // 2. ADMIN ROUTE MAPPING
    // ========================================================

    describe("Admin route mapping", () => {

        test.each(adminRoutes)(
            "$method $path calls $handler",
            async ({ method, path, handler }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        ADMIN_TOKEN
                    );

                expect(response.status).toBe(200);

                expect(response.body.handler)
                    .toBe(handler);

                expect(response.body.userId)
                    .toBe(101);

                expect(response.body.role)
                    .toBe("Admin");

                expect(
                    chatController[handler]
                ).toHaveBeenCalledTimes(1);
            }
        );

    });

    // ========================================================
    // 3. DAILY ROUTE MAPPING
    // ========================================================

    describe("Daily route mapping", () => {

        test.each(dailyRoutes)(
            "Customer $method $path calls $handler",
            async ({ method, path, handler }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        CUSTOMER_TOKEN
                    );

                expect(response.status).toBe(200);

                expect(response.body.handler)
                    .toBe(handler);

                expect(response.body.userId)
                    .toBe(103);

                expect(response.body.role)
                    .toBe("Customer");

                expect(
                    chatController[handler]
                ).toHaveBeenCalledTimes(1);
            }
        );

        test.each(dailyRoutes)(
            "Pharmacist $method $path calls $handler",
            async ({ method, path, handler }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        PHARMACIST_TOKEN
                    );

                expect(response.status).toBe(200);

                expect(response.body.handler)
                    .toBe(handler);

                expect(response.body.userId)
                    .toBe(102);

                expect(response.body.role)
                    .toBe("Pharmacist");

                expect(
                    chatController[handler]
                ).toHaveBeenCalledTimes(1);
            }
        );

    });

    // ========================================================
    // 4. AUTHENTICATION PROTECTION
    // ========================================================

    describe("Authentication protection", () => {

        test.each([
            ...adminRoutes,
            ...dailyRoutes
        ])(
            "$method $path requires authentication",
            async ({ method, path }) => {

                const response = await request(app)
                    [method](path);

                expect(response.status).toBe(401);

                expect(response.body.status)
                    .toBe(401);

                expect(response.body.success)
                    .toBe(false);

                expectNoControllerCalled();
            }
        );

        test("rejects an invalid test token", async () => {
            const response = await request(app)
                .get("/chat/admin/conversations")
                .set(
                    "Authorization",
                    "Bearer invalid-unit-token"
                );

            expect(response.status).toBe(401);

            expectNoControllerCalled();
        });

        test("runs authentication middleware", async () => {
            await request(app)
                .get("/chat/admin/conversations")
                .set(
                    "Authorization",
                    ADMIN_TOKEN
                );

            expect(authenticate)
                .toHaveBeenCalledTimes(1);
        });

    });

    // ========================================================
    // 5. ADMIN ROLE PROTECTION
    // ========================================================

    describe("Admin role protection", () => {

        test.each(adminRoutes)(
            "Customer cannot access $method $path",
            async ({ method, path }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        CUSTOMER_TOKEN
                    );

                expect(response.status).toBe(403);

                expect(response.body.success)
                    .toBe(false);

                expectNoControllerCalled();
            }
        );

        test.each(adminRoutes)(
            "Pharmacist cannot access $method $path",
            async ({ method, path }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        PHARMACIST_TOKEN
                    );

                expect(response.status).toBe(403);

                expectNoControllerCalled();
            }
        );

    });

    // ========================================================
    // 6. DAILY CHAT ROLE PROTECTION
    // ========================================================

    describe("Daily chat role protection", () => {

        test.each(dailyRoutes)(
            "Admin cannot access $method $path",
            async ({ method, path }) => {

                const response = await request(app)
                    [method](path)
                    .set(
                        "Authorization",
                        ADMIN_TOKEN
                    );

                expect(response.status).toBe(403);

                expectNoControllerCalled();
            }
        );

    });

    // ========================================================
    // 7. AUTHENTICATED IDENTITY
    // ========================================================

    describe("Authenticated user identity", () => {

        test("does not use userId supplied in request body", async () => {
            const response = await request(app)
                .post("/chat/admin/conversations")
                .set(
                    "Authorization",
                    ADMIN_TOKEN
                )
                .send({
                    title: "Inventory Analysis",
                    userId: 999,
                    role: "Customer"
                });

            expect(response.status).toBe(200);

            // The mock auth identifies the Admin as 101.
            expect(response.body.userId)
                .toBe(101);

            expect(response.body.role)
                .toBe("Admin");
        });

        test("body role cannot grant Admin permission", async () => {
            const response = await request(app)
                .post("/chat/admin/conversations")
                .set(
                    "Authorization",
                    CUSTOMER_TOKEN
                )
                .send({
                    title: "Unauthorized Chat",
                    role: "Admin",
                    userId: 101
                });

            expect(response.status).toBe(403);

            expectNoControllerCalled();
        });

        test("passes route conversation ID to controller", async () => {
            const response = await request(app)
                .get(
                    `/chat/admin/conversations/${CONVERSATION_ID}`
                )
                .set(
                    "Authorization",
                    ADMIN_TOKEN
                );

            expect(response.status).toBe(200);

            expect(response.body.conversationId)
                .toBe(CONVERSATION_ID);
        });

    });

    // ========================================================
    // 8. UNKNOWN CHAT ROUTES
    // ========================================================

    describe("Unknown chatbot endpoints", () => {

        test("returns 404 for an unknown authenticated route", async () => {
            const response = await request(app)
                .get("/chat/unknown")
                .set(
                    "Authorization",
                    ADMIN_TOKEN
                );

            expect(response.status).toBe(404);

            expectNoControllerCalled();
        });

        test("returns 404 for an unknown Admin endpoint", async () => {
            const response = await request(app)
                .get("/chat/admin/unknown")
                .set(
                    "Authorization",
                    ADMIN_TOKEN
                );

            expect(response.status).toBe(404);

            expectNoControllerCalled();
        });

    });

});
