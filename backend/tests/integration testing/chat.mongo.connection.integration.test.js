
"use strict";

const {
    connectMongoDB,
    closeMongoDB
} = require("../../config/mongo");

describe("Chat MongoDB Integration Test Isolation", () => {

    afterAll(async () => {
        await closeMongoDB();
    });

    test("connects only to the dedicated MongoDB test database", async () => {

        // Verify SQL test database configuration.
        expect(process.env.DB_NAME).toBe(
            "smart_pharmacy_test"
        );

        // Verify MongoDB test database configuration.
        expect(process.env.MONGODB_DB_NAME).toBe(
            "smart_pharmacy_ai_test"
        );

        const db = await connectMongoDB();

        // Verify the database actually selected by the driver.
        expect(db.databaseName).toBe(
            "smart_pharmacy_ai_test"
        );

        // Read-only operation to verify access.
        const collections = await db
            .listCollections({}, { nameOnly: true })
            .toArray();

        expect(Array.isArray(collections)).toBe(true);

        console.log(
            "Verified MongoDB test database:",
            db.databaseName
        );
    });

});
