import { FuzzyMatcher } from "../utils/fuzzyMatcher";

export class ConversationIntentParser {
    private fuzzyMatcher = new FuzzyMatcher();

    private causalPattern = [

        // Greetings
        "hello",
        "hi",
        "hey",
        "heya",
        "yo",
        "hola",

        // Small talk
        "how are you",
        "how's your day",
        "how are things",
        "what's up",
        "wassup",

        // Greetings by time
        "good morning",
        "good evening",
        "good afternoon",
        "good night",

        // Gratitude
        "thanks",
        "thank you",
        "thank",
        "thx",
        "ty",

        // Acknowledgements
        "ok",
        "okay",
        "cool",
        "nice",
        "great",
        "awesome",
        "perfect",
        "sounds good",

        // Farewell
        "bye",
        "goodbye",
        "see you",
        "take care",

        // Casual confirmations
        "got it",
        "understood",
        "makes sense",

        // Very short conversational prompts
        "who are you",
        "what can you do",
    ];
    
    isCausal(query: string): boolean {
        const lower = query.toLowerCase().trim();

        // 1. Exact phrase matches (for multi-word patterns like "how are you")
        for (const pattern of this.causalPattern) {
            if (pattern.includes(" ")) {
                if (lower === pattern || lower.startsWith(pattern + " ") || lower.endsWith(" " + pattern) || lower.includes(" " + pattern + " ")) {
                    return true;
                }
            }
        }

        // 2. Exact word matches (for single-word patterns like "hi", "do", "ok")
        // Split by non-alphanumeric characters to isolate words (ignoring code separators like backslashes/dots)
        const words = lower.split(/[^a-z0-9]+/i).filter(Boolean);
        for (const word of words) {
            for (const pattern of this.causalPattern) {
                if (!pattern.includes(" ")) {
                    if (word === pattern) {
                        return true;
                    }
                }
            }
        }

        // 3. Fuzzy matches (restricted to words/patterns > 3 chars to prevent false positives on 'do', 'it', 'hi')
        for (const word of words) {
            if (word.length > 3) {
                for (const pattern of this.causalPattern) {
                    if (!pattern.includes(" ") && pattern.length > 3) {
                        if (this.fuzzyMatcher.matches(word, pattern)) {
                            return true;
                        }
                    }
                }
            }
        }

        return false;
    }
}