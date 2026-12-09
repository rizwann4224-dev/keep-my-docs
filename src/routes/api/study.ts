  const continuationDeadline = Date.now() + ACQUIRE_DEADLINE_MS;
            for (
              let round = 0;
              round < 4 &&
              (data.mode === "mark" || data.mode === "challenge"
                ? continuationMarkingGeminiKeys(
                    servedGoogleKey || undefined,
                    full.trim().length > 0,
                  ).length > 0
                : continuationGeminiKeys(
                    servedGoogleKey || undefined,
                    full.trim().length > 0,
                  ).length > 0) &&
