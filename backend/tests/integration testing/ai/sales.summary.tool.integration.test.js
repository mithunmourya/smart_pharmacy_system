
"use strict";

// Phase 7 - Admin Sales Summary Integration Tests
//
// Uses real MySQL test database.
// Never runs against production.
// Creates temporary users and sales.
// Cleans up test-created records.

const db = require("../../../config/db");

const {
  getSalesSummary
} = require("../../../ai/tools/sales.summary.tool");

const {
  executeRegisteredTool
} = require("../../../ai/tools/tool.registry");

const ADMIN = {
  role: "Admin",
  userId: 1
};

const START_DATE = "2032-11-14";
const END_DATE = "2032-11-16";

const EXPECTED_TOTAL = "400.00";

function utcSeconds(value) {
  return Date.parse(value) / 1000;
}

describe("Phase 7 - Admin Sales Summary Integration", () => {
  const runId =
    `AI-SALES-${process.pid}-${Date.now().toString(36)}`;

  let pharmacistId = null;
  let verifiedTestDatabase = false;

  const saleIds = [];

  async function insertSale({
    amount,
    paymentMode,
    timestamp
  }) {
    const [result] = await db.execute(
      `
        INSERT INTO sales
        (
          customer_id,
          pharmacist_id,
          total_amount,
          payment_mode,
          created_at
        )
        VALUES
        (
          NULL,
          ?,
          ?,
          ?,
          FROM_UNIXTIME(?)
        )
      `,
      [
        pharmacistId,
        amount,
        paymentMode,
        utcSeconds(timestamp)
      ]
    );

    saleIds.push(result.insertId);

    return result.insertId;
  }

  beforeAll(async () => {
    // 1. Protect production databases.
    const [databaseRows] = await db.execute(
      "SELECT DATABASE() AS db_name"
    );

    const databaseName = databaseRows[0]?.db_name;

    if (databaseName !== "smart_pharmacy_test") {
      throw new Error(
        `UNSAFE DATABASE: ${databaseName}. ` +
        "Expected smart_pharmacy_test."
      );
    }

    verifiedTestDatabase = true;

    // 2. Reserve an isolated future testing period.
    // Existing rows must never be included in
    // the expected fixture totals.
    const [existingRows] = await db.execute(
      `
        SELECT COUNT(*) AS existing_count
        FROM sales
        WHERE created_at >= FROM_UNIXTIME(?)
          AND created_at < FROM_UNIXTIME(?)
      `,
      [
        utcSeconds("2032-10-01T00:00:00Z"),
        utcSeconds("2032-12-01T00:00:00Z")
      ]
    );

    if (Number(existingRows[0].existing_count) !== 0) {
      throw new Error(
        "TEST_DATE_RANGE_ALREADY_CONTAINS_SALES"
      );
    }

    // 3. Create a test-only pharmacist user
    // to satisfy the sales foreign key.
    const [userResult] = await db.execute(
      `
        INSERT INTO users
        (
          name,
          email,
          password_hash,
          role
        )
        VALUES (?, ?, ?, ?)
      `,
      [
        `Sales Test Pharmacist ${runId}`,
        `${runId.toLowerCase()}@example.test`,
        "INTEGRATION_TEST_ACCOUNT_NOT_FOR_LOGIN",
        "Pharmacist"
      ]
    );

    pharmacistId = userResult.insertId;

    // 4. Insert three sales inside the selected
    // reporting period.

    // First day, midnight UTC.
    // Also tests a walk-in customer.
    await insertSale({
      amount: "100.10",
      paymentMode: "Cash",
      timestamp: "2032-11-14T00:00:00Z"
    });

    // Middle day.
    await insertSale({
      amount: "249.25",
      paymentMode: "Card",
      timestamp: "2032-11-15T12:30:00Z"
    });

    // Final day, last second UTC.
    await insertSale({
      amount: "50.65",
      paymentMode: "UPI",
      timestamp: "2032-11-16T23:59:59Z"
    });

    // 5. Insert two sales outside the period.

    // Immediately before the reporting window.
    await insertSale({
      amount: "999.99",
      paymentMode: "Cash",
      timestamp: "2032-11-13T23:59:59Z"
    });

    // Immediately after the reporting window.
    await insertSale({
      amount: "888.88",
      paymentMode: "Card",
      timestamp: "2032-11-17T00:00:00Z"
    });
  });

  afterAll(async () => {
    try {
      if (verifiedTestDatabase) {
        // Delete ONLY test-created sales.
        for (const saleId of saleIds.reverse()) {
          await db.execute(
            `
              DELETE FROM sales
              WHERE sale_id = ?
                AND pharmacist_id = ?
            `,
            [saleId, pharmacistId]
          );
        }

        // Delete ONLY the test-created user.
        if (pharmacistId !== null) {
          await db.execute(
            "DELETE FROM users WHERE user_id = ?",
            [pharmacistId]
          );
        }
      }
    } finally {
      await db.end();
    }
  });

  // ==========================================
  // ADMIN SALES SUMMARY
  // ==========================================

  test("Admin reads real sales totals", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: START_DATE,
      endDate: END_DATE
    });

    expect(result.tool).toBe("get_sales_summary");

    expect(result.summary.saleCount).toBe(3);

    expect(
      result.summary.grossSalesAmount
    ).toBe(EXPECTED_TOTAL);

    expect(result.period).toEqual({
      startDate: START_DATE,
      endDate: END_DATE,
      timeZone: "UTC"
    });
  });

  test("Correctly counts Cash, Card and UPI", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: START_DATE,
      endDate: END_DATE
    });

    expect(
      result.summary.paymentModeCounts
    ).toEqual({
      Cash: 1,
      Card: 1,
      UPI: 1
    });
  });

  test("Includes walk-in sales", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: "2032-11-14",
      endDate: "2032-11-14"
    });

    expect(result.summary.saleCount).toBe(1);

    expect(
      result.summary.grossSalesAmount
    ).toBe("100.10");

    expect(
      result.summary.paymentModeCounts.Cash
    ).toBe(1);
  });

  // ==========================================
  // DATE FILTERING
  // ==========================================

  test("Filters sales by a single UTC date", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: "2032-11-15",
      endDate: "2032-11-15"
    });

    expect(result.summary.saleCount).toBe(1);

    expect(
      result.summary.grossSalesAmount
    ).toBe("249.25");

    expect(
      result.summary.paymentModeCounts.Card
    ).toBe(1);
  });

  test("Includes sales on the final date", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: "2032-11-16",
      endDate: "2032-11-16"
    });

    expect(result.summary.saleCount).toBe(1);

    expect(
      result.summary.grossSalesAmount
    ).toBe("50.65");

    expect(
      result.summary.paymentModeCounts.UPI
    ).toBe(1);
  });

  test("Excludes sales outside the selected dates", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: START_DATE,
      endDate: END_DATE
    });

    expect(result.summary.saleCount).toBe(3);

    expect(
      result.summary.grossSalesAmount
    ).toBe("400.00");
  });

  test("Returns zero totals for a period without sales", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: "2032-10-04",
      endDate: "2032-10-04"
    });

    expect(result.summary).toEqual({
      saleCount: 0,
      grossSalesAmount: "0.00",
      paymentModeCounts: {
        Cash: 0,
        Card: 0,
        UPI: 0
      }
    });
  });

  // ==========================================
  // ROLE SECURITY
  // ==========================================

  test.each([
    "Pharmacist",
    "Customer"
  ])("%s cannot access Admin sales summary", async role => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getSalesSummary({
          role,
          startDate: START_DATE,
          endDate: END_DATE
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN"
      });

      // Authorization must occur before SQL.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Registered tool executes with trusted Admin identity", async () => {
    const result = await executeRegisteredTool({
      trustedAuthContext: ADMIN,
      toolName: "get_sales_summary",
      toolArguments: {
        startDate: START_DATE,
        endDate: END_DATE
      }
    });

    expect(result.summary.saleCount).toBe(3);

    expect(
      result.summary.grossSalesAmount
    ).toBe("400.00");
  });

  test.each([
    "Pharmacist",
    "Customer"
  ])("Registry rejects %s sales summary access", async role => {
    await expect(
      executeRegisteredTool({
        trustedAuthContext: {
          role,
          userId: 2
        },
        toolName: "get_sales_summary",
        toolArguments: {
          startDate: START_DATE,
          endDate: END_DATE
        }
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN"
    });
  });

  // ==========================================
  // INPUT VALIDATION
  // ==========================================

  test("Rejects invalid date ranges", async () => {
    await expect(
      getSalesSummary({
        role: "Admin",
        startDate: "2032-11-17",
        endDate: "2032-11-14"
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
      status: 400
    });
  });

  test("Rejects SQL injection in date arguments", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getSalesSummary({
          role: "Admin",
          startDate: "2032-11-14' OR 1=1 --",
          endDate: END_DATE
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_ARGUMENTS",
        status: 400
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Rejects ranges longer than 366 days", async () => {
    await expect(
      getSalesSummary({
        role: "Admin",
        startDate: "2030-01-01",
        endDate: "2032-11-16"
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
      status: 400
    });
  });

  // ==========================================
  // DATA PRIVACY
  // ==========================================

  test("Does not expose user identities", async () => {
    const result = await getSalesSummary({
      role: "Admin",
      startDate: START_DATE,
      endDate: END_DATE
    });

    expect(result).not.toHaveProperty("customerId");
    expect(result).not.toHaveProperty("pharmacistId");

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(runId);
    expect(serialized).not.toContain("password_hash");
    expect(serialized).not.toContain("customer_id");
    expect(serialized).not.toContain("pharmacist_id");
  });
});
