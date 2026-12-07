
"use strict";

const {
    MAX_GEMINI_KEYS,
    loadGeminiCredentials,
    groupGeminiCredentials
} = require("../../ai/config/geminiKeys");

describe("Gemini Five-Key Configuration Unit Tests", () => {

    function makeTestEnv() {
        const env = {};

        for (let i = 1; i <= 5; i++) {
            env[`GEMINI_API_KEY_${i}`] =
                `fake-test-key-${i}`;

            env[`GEMINI_PROJECT_ID_${i}`] =
                `test-project-${i}`;
        }

        return env;
    }

    test("supports exactly five configured key slots", () => {
        expect(MAX_GEMINI_KEYS).toBe(5);

        const credentials =
            loadGeminiCredentials(makeTestEnv());

        expect(credentials).toHaveLength(5);
    });

    test("preserves key priority order", () => {
        const credentials =
            loadGeminiCredentials(makeTestEnv());

        expect(
            credentials.map(item => item.slot)
        ).toEqual([1, 2, 3, 4, 5]);
    });

    test("groups five distinct Google Cloud projects", () => {
        const credentials =
            loadGeminiCredentials(makeTestEnv());

        const projects =
            groupGeminiCredentials(credentials);

        expect(projects).toHaveLength(5);
    });

    test("groups keys sharing the same project quota", () => {
        const env = makeTestEnv();

        env.GEMINI_PROJECT_ID_4 =
            env.GEMINI_PROJECT_ID_1;

        const credentials =
            loadGeminiCredentials(env);

        const projects =
            groupGeminiCredentials(credentials);

        expect(projects).toHaveLength(4);

        const shared = projects.find(
            project =>
                project.projectId === "test-project-1"
        );

        expect(
            shared.credentials.map(item => item.slot)
        ).toEqual([1, 4]);
    });

    test("rejects a missing API key", () => {
        const env = makeTestEnv();

        delete env.GEMINI_API_KEY_3;

        expect(() =>
            loadGeminiCredentials(env)
        ).toThrow(
            "Gemini credential slot 3 is incomplete"
        );
    });

    test("rejects a missing project ID", () => {
        const env = makeTestEnv();

        delete env.GEMINI_PROJECT_ID_5;

        expect(() =>
            loadGeminiCredentials(env)
        ).toThrow(
            "Gemini credential slot 5 is incomplete"
        );
    });

    test("rejects duplicate API keys", () => {
        const env = makeTestEnv();

        env.GEMINI_API_KEY_2 =
            env.GEMINI_API_KEY_1;

        expect(() =>
            loadGeminiCredentials(env)
        ).toThrow(
            "Duplicate Gemini credential in slot 2"
        );
    });

    test("does not expose API keys in validation errors", () => {
        const env = makeTestEnv();

        env.GEMINI_API_KEY_5 =
            env.GEMINI_API_KEY_1;

        let errorMessage = "";

        try {
            loadGeminiCredentials(env);
        } catch (error) {
            errorMessage = error.message;
        }

        expect(errorMessage).not.toContain(
            env.GEMINI_API_KEY_1
        );
    });
});
