
"use strict";

// ======================================================
// PHASE 6 - STEP 3I.2A
// MEDICAL RAG ROLE PERMISSION UNIT TESTS
//
// No MongoDB, Gemini, MySQL or API calls.
// ======================================================

const {
  getAllowedTools,
  isToolAllowed,
  requireToolAllowed,
} = require(
  "../../../ai/tools/tool.permissions"
);

const MEDICAL_RAG_TOOL =
  "search_verified_medical_knowledge";

// ======================================================
// TESTS
// ======================================================

describe(
  "Phase 6 - Medical RAG Tool Permissions",
  () => {

    // ==================================================
    // 1. MEDICAL RAG ACCESS
    // ==================================================

    test.each([
      "Admin",
      "Pharmacist",
      "Customer",
    ])(
      "%s can access verified medical knowledge",
      (role) => {
        expect(
          getAllowedTools(role)
        ).toContain(
          MEDICAL_RAG_TOOL
        );

        expect(
          isToolAllowed(
            role,
            MEDICAL_RAG_TOOL
          )
        ).toBe(true);

        expect(
          requireToolAllowed(
            role,
            MEDICAL_RAG_TOOL
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // 2. ROLE ISOLATION
    // ==================================================

    test(
      "Customer cannot access internal inventory tools",
      () => {
        const forbidden = [
          "get_inventory_summary",
          "search_inventory",
          "get_medicine_batches",
          "get_low_stock_medicines",
          "get_expiring_batches",
        ];

        for (const tool of forbidden) {
          expect(
            isToolAllowed(
              "Customer",
              tool
            )
          ).toBe(false);
        }
      }
    );

    test(
      "Customer cannot access internal manufacturer tools",
      () => {
        const forbidden = [
          "list_manufacturers",
          "get_manufacturer_details",
          "search_manufacturer_medicines",
        ];

        for (const tool of forbidden) {
          expect(
            isToolAllowed(
              "Customer",
              tool
            )
          ).toBe(false);
        }
      }
    );

    test(
      "Pharmacist cannot access Admin analytics tools",
      () => {
        const forbidden = [
          "get_sales_summary",
          "get_sales_trends",
          "get_top_selling_medicines",
          "get_sales_by_manufacturer",
          "get_medicine_sales_history",
          "get_stock_risk_analysis",
        ];

        for (const tool of forbidden) {
          expect(
            isToolAllowed(
              "Pharmacist",
              tool
            )
          ).toBe(false);
        }
      }
    );

    test(
      "Customer cannot access Admin analytics tools",
      () => {
        const forbidden = [
          "get_sales_summary",
          "get_sales_trends",
          "get_top_selling_medicines",
          "get_sales_by_manufacturer",
          "get_medicine_sales_history",
          "get_stock_risk_analysis",
        ];

        for (const tool of forbidden) {
          expect(
            isToolAllowed(
              "Customer",
              tool
            )
          ).toBe(false);
        }
      }
    );

    test(
      "Admin cannot access Customer purchase-history tools",
      () => {
        expect(
          isToolAllowed(
            "Admin",
            "get_my_purchases"
          )
        ).toBe(false);

        expect(
          isToolAllowed(
            "Admin",
            "get_my_purchase_details"
          )
        ).toBe(false);
      }
    );

    test(
      "Pharmacist cannot access Customer purchase-history tools",
      () => {
        expect(
          isToolAllowed(
            "Pharmacist",
            "get_my_purchases"
          )
        ).toBe(false);

        expect(
          isToolAllowed(
            "Pharmacist",
            "get_my_purchase_details"
          )
        ).toBe(false);
      }
    );

    // ==================================================
    // 3. PRESERVE EXISTING PHASE 5 PERMISSIONS
    // ==================================================

    test(
      "Customer retains public medicine and purchase tools",
      () => {
        const allowed = [
          "search_public_medicines",
          "check_public_availability",
          "get_my_purchases",
          "get_my_purchase_details",
        ];

        for (const tool of allowed) {
          expect(
            isToolAllowed(
              "Customer",
              tool
            )
          ).toBe(true);
        }
      }
    );

    test(
      "Pharmacist retains authorized pharmacy tools",
      () => {
        const allowed = [
          "search_medicines",
          "get_medicine_details",
          "list_manufacturers",
          "get_manufacturer_details",
          "get_inventory_summary",
          "get_low_stock_medicines",
          "get_expiring_batches",
        ];

        for (const tool of allowed) {
          expect(
            isToolAllowed(
              "Pharmacist",
              tool
            )
          ).toBe(true);
        }
      }
    );

    test(
      "Admin retains authorized medicine and inventory tools",
      () => {
        const allowed = [
          "search_medicines",
          "get_medicine_details",
          "list_manufacturers",
          "get_inventory_summary",
          "get_medicine_batches",
          "get_low_stock_medicines",
        ];

        for (const tool of allowed) {
          expect(
            isToolAllowed(
              "Admin",
              tool
            )
          ).toBe(true);
        }
      }
    );

    // ==================================================
    // 4. UNKNOWN ROLES
    // ==================================================

    test.each([
      "admin",
      "ADMIN",
      "pharmacist",
      "customer",
      "Visitor",
      "SuperAdmin",
      "",
      null,
      undefined,
      123,
      {},
      [],
      "__proto__",
      "constructor",
      "toString",
    ])(
      "Unknown role %p has no tool access",
      (role) => {
        expect(
          getAllowedTools(role)
        ).toEqual([]);

        expect(
          isToolAllowed(
            role,
            MEDICAL_RAG_TOOL
          )
        ).toBe(false);
      }
    );

    // ==================================================
    // 5. FORBIDDEN TOOLS
    // ==================================================

    test.each([
      "create_sale",
      "update_stock",
      "delete_medicine",
      "update_user",
      "execute_sql",
      "delete_customer",
      "modify_prescription",
      "search_unverified_medical_knowledge",
      "__proto__",
      "constructor",
      "toString",
      "",
      null,
      undefined,
    ])(
      "Forbidden tool %p is not permitted",
      (tool) => {
        for (
          const role of [
            "Admin",
            "Pharmacist",
            "Customer",
          ]
        ) {
          expect(
            isToolAllowed(
              role,
              tool
            )
          ).toBe(false);
        }
      }
    );

    // ==================================================
    // 6. REQUIRE PERMISSION
    // ==================================================

    test(
      "Forbidden access throws a stable 403 error",
      () => {
        expect(() =>
          requireToolAllowed(
            "Customer",
            "get_inventory_summary"
          )
        ).toThrow(
          "AI tool is not permitted."
        );

        try {
          requireToolAllowed(
            "Customer",
            "get_inventory_summary"
          );
        } catch (error) {
          expect(error.status)
            .toBe(403);

          expect(error.code)
            .toBe(
              "AI_TOOL_FORBIDDEN"
            );
        }
      }
    );

    test(
      "Invalid role cannot require any tool",
      () => {
        expect(() =>
          requireToolAllowed(
            "Unknown",
            MEDICAL_RAG_TOOL
          )
        ).toThrow(
          "AI tool is not permitted."
        );
      }
    );

    // ==================================================
    // 7. IMMUTABILITY
    // ==================================================

    test(
      "Returned role tool lists cannot change the policy",
      () => {
        const first =
          getAllowedTools("Customer");

        first.push("update_stock");

        first.splice(
          first.indexOf(
            MEDICAL_RAG_TOOL
          ),
          1
        );

        const second =
          getAllowedTools("Customer");

        expect(second)
          .toContain(
            MEDICAL_RAG_TOOL
          );

        expect(second)
          .not.toContain(
            "update_stock"
          );

        expect(first)
          .not.toBe(second);
      }
    );

    test(
      "Every role has a duplicate-free tool list",
      () => {
        for (
          const role of [
            "Admin",
            "Pharmacist",
            "Customer",
          ]
        ) {
          const tools =
            getAllowedTools(role);

          expect(
            new Set(tools).size
          ).toBe(
            tools.length
          );
        }
      }
    );

    test(
      "Medical RAG appears exactly once for each role",
      () => {
        for (
          const role of [
            "Admin",
            "Pharmacist",
            "Customer",
          ]
        ) {
          const occurrences =
            getAllowedTools(role)
              .filter(
                (tool) =>
                  tool === MEDICAL_RAG_TOOL
              );

          expect(occurrences)
            .toHaveLength(1);
        }
      }
    );

    // ==================================================
    // 8. PUBLIC INTERFACE
    // ==================================================

    test(
      "Permission module preserves its existing exports",
      () => {
        const exported = require(
          "../../../ai/tools/tool.permissions"
        );

        expect(
          Object.keys(exported).sort()
        ).toEqual([
          "getAllowedTools",
          "isToolAllowed",
          "requireToolAllowed",
        ].sort());
      }
    );

  }
);
