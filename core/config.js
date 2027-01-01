export const CONFIG = {
    "ui": {
        "renderWindowMessages": 50,
        "maxHistory": 30,
        "maxToolDepth": 5,
        "throttleFpsMs": 33,
        "streamRenderIntervalMs": 15
    },
    "worker": {
        "chunkSizeMb": 2,
        "maxDownloadConcurrency": 8,
        "maxTokens": 1024,
        "temperature": 0.7,
        "topK": 20,
        "topP": 0.9,
        "repetitionPenalty": 1.15
    },
    // Dedicated settings for active game turns (chess, checkers)
    "games": {
        "temperature": 0.2,
        "maxTokens": 256,
        "repetitionPenalty": 1.05
    },
    // Per-model-tier token budgets.
    // contextLimit : hard cap sent to the ONNX runtime (tokens).
    // genTokens    : max new tokens the model may generate per turn.
    // sysPromptEst : estimated tokens consumed by the worker's own system prompt
    //                (lite ≈ persona only, compact ≈ dynamic tool subset,
    //                 full ≈ complete tool catalogue + 40 examples).
    // maxHistory   : how many chat messages getMessagesWindow() may send.
    "tiers": {
        "lite":    { "contextLimit": 2048,   "genTokens": 256,  "sysPromptEst": 80,   "maxHistory": 6,   "temperature": 0.7, "repetitionPenalty": 1.18 },
        "compact": { "contextLimit": 4096,   "genTokens": 1024, "sysPromptEst": 450,  "maxHistory": 14,  "temperature": 0.6, "repetitionPenalty": 1.15 },
        "3b":      { "contextLimit": 8192,   "genTokens": 1280, "sysPromptEst": 3100, "maxHistory": 16,  "temperature": 0.6, "repetitionPenalty": 1.10 },
        "4b":      { "contextLimit": 8192,   "genTokens": 1536, "sysPromptEst": 3100, "maxHistory": 20,  "temperature": 0.6, "repetitionPenalty": 1.08 },
        "cloud":   { "contextLimit": 128000, "genTokens": 8192, "sysPromptEst": 3500, "maxHistory": 200, "temperature": 0.7, "repetitionPenalty": 1.00 }
    }
};

