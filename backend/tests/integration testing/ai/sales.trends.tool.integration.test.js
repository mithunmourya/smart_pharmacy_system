
"use strict";

// Phase 7 - Admin Sales Trends Integration Tests
//
// Uses real MySQL test database.
// No Gemini calls.
// Never runs against production.
//
// Creates:
// - One temporary Pharmacist user
// - Five temporary sales
//
// Verifies:
// - Daily sales and revenue
// - UTC date boundaries
// - Zero-sale days
// - Admin-only access
// - Registry security
// - Input validation
// - Customer-data privacy
//
// Cleans up its own records.

const db = require("../../../config/db");

const {
  getSalesTrends,
} = require("../../../ai/tools/sales.trends.tool");

const {
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

const ADMIN = {
  role: "Admin",
  userId: 1,
};

const START_DATE = "2032-11-14";
const END_DATE = "2032-11-16";

const EXPECTED_TOTAL = "400.00";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function utcSeconds(timestamp) {
  return Date.parse(timestamp) / 1000;
}

function expectedDay(date, saleCount, amount) {
  return {
    date,
    saleCount,
    grossSalesAmount: amount,
  };
}

describe("Phase 7 - Admin Sales Trends Integration", () => {
  const runId =
    `AI-TRENDS-${process.pid}-${Date.now().toString(36)}`;

  let pharmacistId = null;
  let verifiedTestDatabase = false;

  const saleIds = [];

  async function insertSale({
    amount,
    paymentMode,
    timestamp,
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
        utcSeconds(timestamp),
      ]
    );

    saleIds.push(result.insertId);

    return result.insertId;
  }

  async function readTrends(
    startDate = START_DATE,
    endDate = END_DATE
  ) {
    return getSalesTrends({
      role: "Admin",
      startDate,
      endDate,
    });
  }

  beforeAll(async () => {
    // ======================================
    // DATABASE SAFETY
    // ======================================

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

    // Do not mix fixtures with existing sales.
    const [existingRows] = await db.execute(
      `
        SELECT COUNT(*) AS existing_count
        FROM sales
        WHERE created_at >= FROM_UNIXTIME(?)
          AND created_at < FROM_UNIXTIME(?)
      `,
      [
        utcSeconds("2032-10-01T00:00:00Z"),
        utcSeconds("2032-12-01T00:00:00Z"),
      ]
    );

    if (Number(existingRows[0].existing_count) !== 0) {
      throw new Error(
        "TEST_DATE_RANGE_ALREADY_CONTAINS_SALES"
      );
    }

    // ======================================
    // CREATE TEMPORARY PHARMACIST
    // ======================================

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
        `Sales Trends Pharmacist ${runId}`,
        `${runId.toLowerCase()}@example.test`,
        "INTEGRATION_TEST_ACCOUNT_NOT_FOR_LOGIN",
        "Pharmacist",
      ]
    );

    pharmacistId = userResult.insertId;

    // ======================================
    // THREE SALES INSIDE THE DATE RANGE
    // ======================================

    // First day at UTC midnight.
    await insertSale({
      amount: "100.10",
      paymentMode: "Cash",
      timestamp: "2032-11-14T00:00:00Z",
    });

    // Middle day.
    await insertSale({
      amount: "249.25",
      paymentMode: "Card",
      timestamp: "2032-11-15T12:30:00Z",
    });

    // Final day at 23:59:59 UTC.
    await insertSale({
      amount: "50.65",
      paymentMode: "UPI",
      timestamp: "2032-11-16T23:59:59Z",
    });

    // ======================================
    // TWO SALES OUTSIDE THE DATE RANGE
    // ======================================

    // Just before the selected range.
    await insertSale({
      amount: "999.99",
      paymentMode: "Cash",
      timestamp: "2032-11-13T23:59:59Z",
    });

    // Just after the selected range.
    await insertSale({
      amount: "888.88",
      paymentMode: "Card",
      timestamp: "2032-11-17T00:00:00Z",
    });
  });

  afterAll(async () => {
    try {
      if (verifiedTestDatabase) {
        // Delete only the sales created by this suite.
        for (const saleId of [...saleIds].reverse()) {
          await db.execute(
            `
              DELETE FROM sales
              WHERE sale_id = ?
                AND pharmacist_id = ?
            `,
            [saleId, pharmacistId]
          );
        }

        // Delete the temporary pharmacist.
        if (pharmacistId !== null) {
          await db.execute(
            `
              DELETE FROM users
              WHERE user_id = ?
            `,
            [pharmacistId]
          );
        }
      }
    } finally {
      await db.end();
    }
  });

  // ======================================
  // REAL DAILY SALES RESULTS
  // ======================================

  test("Admin retrieves real daily sales trends", async () => {
    const result = await readTrends();

    expect(result.tool).toBe("get_sales_trends");

    expect(result.period).toEqual({
      startDate: START_DATE,
      endDate: END_DATE,
      timeZone: "UTC",
      granularity: "day",
      dayCount: 3,
    });

    expect(result.days).toEqual([
      expectedDay("2032-11-14", 1, "100.10"),
      expectedDay("2032-11-15", 1, "249.25"),
      expectedDay("2032-11-16", 1, "50.65"),
    ]);
  });

  test("Calculates correct total sales", async () => {
    const result = await readTrends();

    expect(result.summary.saleCount).toBe(3);

    expect(
      result.summary.grossSalesAmount
    ).toBe(EXPECTED_TOTAL);
  });

  test("Returns three daily records", async () => {
    const result = await readTrends();

    expect(result.days).toHaveLength(3);

    expect(result.days.map(row => row.date)).toEqual([
      "2032-11-14",
      "2032-11-15",
      "2032-11-16",
    ]);
  });

  // ======================================
  // UTC DATE FILTERING
  // ======================================

  test("Includes the first day at UTC midnight", async () => {
    const result = await readTrends(
      "2032-11-14",
      "2032-11-14"
    );

    expect(result.days).toEqual([
      expectedDay("2032-11-14", 1, "100.10"),
    ]);
  });

  test("Includes sales on the final date", async () => {
    const result = await readTrends(
      "2032-11-16",
      "2032-11-16"
    );

    expect(result.days).toEqual([
      expectedDay("2032-11-16", 1, "50.65"),
    ]);
  });

  test("Filters sales for a single middle date", async () => {
    const result = await readTrends(
      "2032-11-15",
      "2032-11-15"
    );

    expect(result.days).toEqual([
      expectedDay("2032-11-15", 1, "249.25"),
    ]);
  });

  test("Excludes sales outside selected dates", async () => {
    const result = await readTrends();

    expect(result.summary.saleCount).toBe(3);

    expect(
      result.summary.grossSalesAmount
    ).toBe("400.00");

    expect(
      result.days.some(row =>
        row.grossSalesAmount === "999.99" ||
        row.grossSalesAmount === "888.88"
      )
    ).toBe(false);
  });

  // ======================================
  // ZERO-SALE DAYS
  // ======================================

  test("Includes zero-sale days in the trend", async () => {
    const result = await readTrends(
      "2032-11-14",
      "2032-11-17"
    );

    expect(result.days).toHaveLength(4);

    // November 17 has the separate fixture
    // immediately at midnight, so it has one sale.
    expect(result.days[3]).toEqual(
      expectedDay("2032-11-17", 1, "888.88")
    );
  });

  test("Returns zero totals for a date without sales", async () => {
    const result = await readTrends(
      "2032-11-12",
      "2032-11-12"
    );

    expect(result.summary).toEqual({
      saleCount: 0,
      grossSalesAmount: "0.00",
    });

    expect(result.days).toEqual([
      expectedDay("2032-11-12", 0, "0.00"),
    ]);
  });

  test("Fills missing dates with zero values", async () => {
    const result = await readTrends(
      "2032-11-11",
      "2032-11-15"
    );

    expect(result.days).toHaveLength(5);

    expect(result.days[0]).toEqual(
      expectedDay("2032-11-11", 0, "0.00")
    );

    expect(result.days[1]).toEqual(
      expectedDay("2032-11-12", 0, "0.00")
    );

    expect(result.days[3]).toEqual(
      expectedDay("2032-11-14", 1, "100.10")
    );
  });

  test("Supports the maximum 31-day range", async () => {
    const result = await readTrends(
      "2032-10-31",
      "2032-11-30"
    );

    expect(result.period.dayCount).toBe(31);

    expect(result.days).toHaveLength(31);

    expect(result.days[0].date).toBe(
      "2032-10-31"
    );

    expect(result.days[30].date).toBe(
      "2032-11-30"
    );
  });

  // ======================================
  // WALK-IN CUSTOMER SALES
  // ======================================

  test("Includes sales without a customer account", async () => {
    const result = await readTrends(
      "2032-11-14",
      "2032-11-14"
    );

    expect(result.summary.saleCount).toBe(1);

    expect(
      result.summary.grossSalesAmount
    ).toBe("100.10");
  });

  // ======================================
  // ADMIN REGISTRY INTEGRATION
  // ======================================

  test("Executes through secure Admin tool registry", async () => {
    const result = await executeRegisteredTool({
      trustedAuthContext: ADMIN,
      toolName: "get_sales_trends",
      toolArguments: {
        startDate: START_DATE,
        endDate: END_DATE,
      },
    });

    expect(result.tool).toBe("get_sales_trends");

    expect(result.summary).toEqual({
      saleCount: 3,
      grossSalesAmount: "400.00",
    });

    expect(result.days).toHaveLength(3);
  });

  // ======================================
  // ROLE SECURITY
  // ======================================

  test.each([
    "Pharmacist",
    "Customer",
  ])("%s cannot directly access sales trends", async role => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getSalesTrends({
          role,
          startDate: START_DATE,
          endDate: END_DATE,
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test.each([
    "Pharmacist",
    "Customer",
  ])("%s cannot execute registered trends tool", async role => {
    await expect(
      executeRegisteredTool({
        trustedAuthContext: {
          role,
          userId: 2,
        },
        toolName: "get_sales_trends",
        toolArguments: {
          startDate: START_DATE,
          endDate: END_DATE,
        },
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });
  });

  // ======================================
  // INPUT VALIDATION
  // ======================================

  test("Rejects inverted date ranges", async () => {
    await expect(
      readTrends(
        "2032-11-17",
        "2032-11-14"
      )
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("Rejects date ranges longer than 31 days", async () => {
    await expect(
      readTrends(
        "2032-10-01",
        "2032-11-16"
      )
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("Rejects SQL injection in date arguments", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        readTrends(
          "2032-11-14' OR 1=1 --",
          END_DATE
        )
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Rejects missing dates", async () => {
    await expect(
      getSalesTrends({
        role: "Admin",
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("Rejects role override in tool arguments", async () => {
    await expect(
      executeRegisteredTool({
        trustedAuthContext: ADMIN,
        toolName: "get_sales_trends",
        toolArguments: {
          startDate: START_DATE,
          endDate: END_DATE,
          role: "Customer",
        },
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  // ======================================
  // PRIVACY
  // ======================================

  test("Does not expose user identities", async () => {
    const result = await readTrends();

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(runId);
    expect(serialized).not.toContain("customer_id");
    expect(serialized).not.toContain("pharmacist_id");
    expect(serialized).not.toContain("password_hash");

    expect(result).not.toHaveProperty("customerId");
    expect(result).not.toHaveProperty("pharmacistId");
  });

  // ======================================
  // DATA STRUCTURE
  // ======================================

  test("Every daily row has the expected fields", async () => {
    const result = await readTrends();

    for (const day of result.days) {
      expect(Object.keys(day).sort()).toEqual([
        "date",
        "grossSalesAmount",
        "saleCount",
      ]);

      expect(typeof day.date).toBe("string");
      expect(typeof day.saleCount).toBe("number");

      expect(day.grossSalesAmount).toMatch(
        /^\d+\.\d{2}$/
      );
    }
  });

  test("Returned day count matches the date range", async () => {
    const result = await readTrends();

    const expectedDays =
      (
        Date.parse(`${END_DATE}T00:00:00.000Z`) -
        Date.parse(`${START_DATE}T00:00:00.000Z`)
      ) / MS_PER_DAY + 1;

    expect(result.days).toHaveLength(expectedDays);

    expect(result.period.dayCount).toBe(expectedDays);
  });
});
