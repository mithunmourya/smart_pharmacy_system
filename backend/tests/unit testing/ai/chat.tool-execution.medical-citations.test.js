
"use strict";

// ============================================================
// PHASE 6 - TRUSTED MEDICAL CITATION COLLECTION TESTS
//
// Smart Pharmacy Management System
//
// Verifies:
// - Successful medical retrieval grants citation IDs
// - Zero-match retrieval grants no citation IDs
// - Failed retrieval grants no citation IDs
// - Unrelated tools cannot grant medical citations
// - Invalid medical results are rejected
// - Duplicate citations are handled safely
// - Tool-call permissions and limits remain enforced
// - Citation state is isolated between requests
//
// No real Gemini, MongoDB, MySQL or TiDB calls.
// ============================================================

// ============================================================
// 1. MOCK AUTHORITATIVE TOOL REGISTRY
// ============================================================

jest.mock(
  "../../../ai/tools/tool.registry",
  () => ({
    getToolDefinitionsForRole: jest.fn(
      () => [
        {
          name:
            "search_verified_medical_knowledge",
        },
        {
          name: "search_medicines",
        },
      ]
    ),

    executeRegisteredTool: jest.fn(),
  })
);

const {
  createToolCallSession,
  MAX_TOOL_CALLS,
} = require(
  "../../../ai/services/chat.tool-execution"
);

const MEDICAL_TOOL =
  "search_verified_medical_knowledge";

const DOCUMENT_ID =
  "507f1f77bcf86cd799439011";

const CITATION_1 =
  `medical-${DOCUMENT_ID}-1`;

const CITATION_2 =
  `medical-${DOCUMENT_ID}-2`;

const CUSTOMER = Object.freeze({
  role: "Customer",
  userId: 101,
});

// ============================================================
// 2. VERIFIED MEDICAL MATCH FIXTURE
// ============================================================

function medicalMatch(
  chunkIndex = 0,
  overrides = {}
) {
  return {
    content:
      "Asthma can cause wheezing and coughing.",

    score: 0.86,

    citation: {
      citationId:
        `medical-${DOCUMENT_ID}-${chunkIndex + 1}`,

      documentId: DOCUMENT_ID,

      chunkIndex,

      title: "Asthma",

      sourceName: "MedlinePlus",

      sourceUrl:
        "https://medlineplus.gov/asthma.html",

      sourceUpdatedAt: null,
    },

    ...overrides,
  };
}

// ============================================================
// 3. MEDICAL TOOL RESULT FIXTURE
// ============================================================

function medicalResult(matches = []) {
  return {
    tool: MEDICAL_TOOL,

    query: "asthma symptoms",

    count: matches.length,

    matches,

    note: matches.length === 0
      ? "No verified medical reference passages were found."
      : "Use only the returned verified medical evidence.",
  };
}

// ============================================================
// 4. TOOL CALL FIXTURE
// ============================================================

function toolCall(
  id = "medical-call-1",
  name = MEDICAL_TOOL
) {
  return {
    id,

    name,

    args: {
      query: name === MEDICAL_TOOL
        ? "asthma symptoms"
        : "aspirin",
    },
  };
}

// ============================================================
// 5. CREATE ISOLATED TOOL SESSION
// ============================================================

function createHarness({
  user = CUSTOMER,

  executeRegistered =
    jest.fn(async () => medicalResult()),
} = {}) {

  const session = createToolCallSession({
    trustedAuthContext: user,

    executeRegistered,
  });

  return {
    session,
    executeRegistered,
  };
}

// ============================================================
// 6. SECURITY TEST SUITE
// ============================================================

describe(
  "Phase 6 - trusted medical citation collection",
  () => {

    // ========================================================
    // TEST 1 - EMPTY INITIAL STATE
    // ========================================================

    test(
      "New sessions start with no authorized citations",
      () => {
        const h = createHarness();

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);

        expect(
          h.session.getUsedCount()
        ).toBe(0);

        expect(
          h.session.getRemainingCount()
        ).toBe(MAX_TOOL_CALLS);
      }
    );

    // ========================================================
    // TEST 2 - SUCCESSFUL ZERO-MATCH RETRIEVAL
    // ========================================================

    test(
      "Successful zero-match retrieval records a search but grants no citations",
      async () => {
        const h = createHarness();

        const results =
          await h.session.runToolCalls([
            toolCall(),
          ]);

        expect(results).toHaveLength(1);

        expect(
          JSON.parse(results[0].content)
        ).toMatchObject({
          tool: MEDICAL_TOOL,
          count: 0,
          matches: [],
        });

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(1);

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);
      }
    );

    // ========================================================
    // TEST 3 - SUCCESSFUL MEDICAL RETRIEVAL
    // ========================================================

    test(
      "Successful medical retrieval collects verified citation IDs",
      async () => {
        const evidence = medicalResult([
          medicalMatch(0),
          medicalMatch(1),
        ]);

        const h = createHarness({
          executeRegistered:
            jest.fn(async () => evidence),
        });

        await h.session.runToolCalls([
          toolCall(),
        ]);

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([
          CITATION_1,
          CITATION_2,
        ]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(1);
      }
    );

    // ========================================================
    // TEST 4 - IMMUTABLE CITATION SNAPSHOT
    // ========================================================

    test(
      "Citation snapshots cannot modify private session state",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () =>
              medicalResult([
                medicalMatch(0),
              ])
          ),
        });

        await h.session.runToolCalls([
          toolCall(),
        ]);

        const snapshot =
          h.session.getAllowedMedicalCitationIds();

        expect(
          Object.isFrozen(snapshot)
        ).toBe(true);

        expect(() => {
          snapshot.push(CITATION_2);
        }).toThrow();

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([
          CITATION_1,
        ]);
      }
    );

    // ========================================================
    // TEST 5 - DUPLICATE CITATIONS ACROSS SEARCHES
    // ========================================================

    test(
      "Repeated verified citations are de-duplicated",
      async () => {
        const evidence = medicalResult([
          medicalMatch(0),
        ]);

        const h = createHarness({
          executeRegistered:
            jest.fn(async () => evidence),
        });

        await h.session.runToolCalls([
          toolCall("call-1"),
          toolCall("call-2"),
        ]);

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([
          CITATION_1,
        ]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(2);
      }
    );

    // ========================================================
    // TEST 6 - UNRELATED TOOL RESULTS
    // ========================================================

    test(
      "Unrelated pharmacy tool results cannot grant medical citations",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () =>
              medicalResult([
                medicalMatch(0),
              ])
          ),
        });

        await h.session.runToolCalls([
          toolCall(
            "medicine-call",
            "search_medicines"
          ),
        ]);

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 7 - SAFE TOOL ARGUMENT ERROR
    // ========================================================

    test(
      "Failed medical tool calls do not grant citations",
      async () => {
        const failure = Object.assign(
          new Error("Invalid input"),
          {
            code:
              "AI_TOOL_INVALID_ARGUMENTS",
          }
        );

        const h = createHarness({
          executeRegistered: jest.fn(
            async () => {
              throw failure;
            }
          ),
        });

        const results =
          await h.session.runToolCalls([
            toolCall(),
          ]);

        expect(
          JSON.parse(results[0].content)
        ).toMatchObject({
          error: {
            code:
              "AI_TOOL_INVALID_ARGUMENTS",
          },
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 8 - ERROR FIELD IN RESULT
    // ========================================================

    test(
      "Error-bearing tool responses cannot grant citations",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () => ({
              ...medicalResult([
                medicalMatch(0),
              ]),

              error: {
                code: "AI_TOOL_UNAVAILABLE",
              },
            })
          ),
        });

        await h.session.runToolCalls([
          toolCall(),
        ]);

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 9 - INVALID RESULT COUNT
    // ========================================================

    test(
      "Mismatched medical result counts are rejected",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () => ({
              ...medicalResult([
                medicalMatch(0),
              ]),

              count: 2,
            })
          ),
        });

        await expect(
          h.session.runToolCalls([
            toolCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 10 - INVALID CITATION ID
    // ========================================================

    test(
      "Mismatched citation IDs cannot enter the allowlist",
      async () => {
        const invalidMatch =
          medicalMatch(0);

        invalidMatch.citation.citationId =
          CITATION_2;

        const h = createHarness({
          executeRegistered: jest.fn(
            async () =>
              medicalResult([
                invalidMatch,
              ])
          ),
        });

        await expect(
          h.session.runToolCalls([
            toolCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);
      }
    );

    // ========================================================
    // TEST 11 - DUPLICATE CITATIONS IN ONE RESULT
    // ========================================================

    test(
      "Duplicate citation IDs within one result are rejected",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () =>
              medicalResult([
                medicalMatch(0),
                medicalMatch(0),
              ])
          ),
        });

        await expect(
          h.session.runToolCalls([
            toolCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);
      }
    );

    // ========================================================
    // TEST 12 - MALFORMED RESULT
    // ========================================================

    test(
      "Malformed medical tool results are rejected",
      async () => {
        const h = createHarness({
          executeRegistered:
            jest.fn(async () => ({
              message: "Unknown result",
            })),
        });

        await expect(
          h.session.runToolCalls([
            toolCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);
      }
    );

    // ========================================================
    // TEST 13 - RESULT SIZE PROTECTION
    // ========================================================

    test(
      "Oversized medical results are rejected before citation collection",
      async () => {
        const h = createHarness({
          executeRegistered: jest.fn(
            async () => ({
              ...medicalResult([
                medicalMatch(0),
              ]),

              extra: "X".repeat(25000),
            })
          ),
        });

        await expect(
          h.session.runToolCalls([
            toolCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_RESULT_TOO_LARGE",
        });

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 14 - CANCELLATION
    // ========================================================

    test(
      "Cancelled requests execute no tools and grant no citations",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.session.runToolCalls(
            [toolCall()],
            {
              signal: controller.signal,
            }
          )
        ).rejects.toMatchObject({
          code: "AI_REQUEST_CANCELLED",
        });

        expect(
          h.executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          h.session.getAllowedMedicalCitationIds()
        ).toEqual([]);
      }
    );

    // ========================================================
    // TEST 15 - DUPLICATE CALL IDS
    // ========================================================

    test(
      "Duplicate tool call IDs are rejected before execution",
      async () => {
        const h = createHarness();

        await expect(
          h.session.runToolCalls([
            toolCall("duplicate"),
            toolCall("duplicate"),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_DUPLICATE",
        });

        expect(
          h.executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          h.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 16 - ISOLATION BETWEEN REQUESTS
    // ========================================================

    test(
      "Medical citations are never shared between sessions",
      async () => {
        const first = createHarness({
          executeRegistered: jest.fn(
            async () =>
              medicalResult([
                medicalMatch(0),
              ])
          ),
        });

        const second = createHarness();

        await first.session.runToolCalls([
          toolCall(),
        ]);

        expect(
          first.session.getAllowedMedicalCitationIds()
        ).toEqual([
          CITATION_1,
        ]);

        expect(
          second.session.getAllowedMedicalCitationIds()
        ).toEqual([]);

        expect(
          second.session.getMedicalRetrievalCount()
        ).toBe(0);
      }
    );

    // ========================================================
    // TEST 17 - AUTHENTICATED IDENTITY
    // ========================================================

    test.each([
      ["Admin", 1],
      ["Pharmacist", 2],
      ["Customer", 3],
    ])(
      "%s medical retrieval uses trusted backend identity",
      async (role, userId) => {
        const executeRegistered =
          jest.fn(
            async () => medicalResult()
          );

        const h = createHarness({
          user: {
            role,
            userId,
          },

          executeRegistered,
        });

        await h.session.runToolCalls([
          toolCall(),
        ]);

        expect(
          executeRegistered
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role,
            userId,
          },

          toolName:
            MEDICAL_TOOL,

          toolArguments: {
            query: "asthma symptoms",
          },
        });
      }
    );

    // ========================================================
    // TEST 18 - FROZEN PUBLIC SESSION INTERFACE
    // ========================================================

    test(
      "Tool session exposes frozen read-only public methods",
      () => {
        const h = createHarness();

        expect(
          Object.isFrozen(h.session)
        ).toBe(true);

        expect(
          typeof h.session.getAllowedMedicalCitationIds
        ).toBe("function");

        expect(
          typeof h.session.getMedicalRetrievalCount
        ).toBe("function");
      }
    );

  }
);
