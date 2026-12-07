
describe(
  "Phase 6 - RAG readiness before Gemini",
  () => {
    const {
      inspectRagData,
      needsPublication,
    } = require(
      "../../../scripts/verify-medical-rag"
    );

    test(
      "Empty Atlas collections are detected",
      async () => {
        const documents = {
          countDocuments:
            jest.fn().mockResolvedValue(0),
        };

        const chunks = {
          countDocuments:
            jest.fn().mockResolvedValue(0),
        };

        const status =
          await inspectRagData({
            getCollections: async () => ({
              documents,
              chunks,
            }),
          });

        expect(status).toEqual({
          totalDocuments: 0,
          totalChunks: 0,
          publishedDocuments: 0,
          readyChunks: 0,
        });

        expect(
          needsPublication(status)
        ).toBe(true);

        expect(
          chunks.countDocuments
        ).toHaveBeenCalledWith({
          approvalStatus: "approved",
          embeddingStatus: "ready",
          language: "en",
        });
      }
    );

    test(
      "Draft documents do not count as published evidence",
      async () => {
        const documents = {
          countDocuments: jest.fn()
            .mockResolvedValueOnce(4)
            .mockResolvedValueOnce(0),
        };

        const chunks = {
          countDocuments: jest.fn()
            .mockResolvedValueOnce(7)
            .mockResolvedValueOnce(0),
        };

        const status =
          await inspectRagData({
            getCollections: async () => ({
              documents,
              chunks,
            }),
          });

        expect(status).toEqual({
          totalDocuments: 4,
          totalChunks: 7,
          publishedDocuments: 0,
          readyChunks: 0,
        });

        expect(
          needsPublication(status)
        ).toBe(true);
      }
    );

    test(
      "Published document and ready chunks permit a live proof attempt",
      () => {
        expect(
          needsPublication({
            publishedDocuments: 1,
            readyChunks: 4,
          })
        ).toBe(false);
      }
    );

    test(
      "Invalid collection counts are rejected",
      async () => {
        const documents = {
          countDocuments:
            jest.fn().mockResolvedValue(-1),
        };

        const chunks = {
          countDocuments:
            jest.fn().mockResolvedValue(0),
        };

        await expect(
          inspectRagData({
            getCollections: async () => ({
              documents,
              chunks,
            }),
          })
        ).rejects.toThrow(
          "Invalid RAG collection counts"
        );
      }
    );
  }
);
