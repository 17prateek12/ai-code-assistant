import { ContextBlock } from "../share/types/types";

export class AdaptiveBudgetManager {
    apply(
        blocks: ContextBlock[]
    ) {
        return blocks.map((block) => {
            if (block.content.length <= block.maxChars) {
                return block;
            }
            
            // Double-Ended Truncation: Keep the top 40% and bottom 40% to preserve imports & exports
            const keepChars = Math.round(block.maxChars * 0.4);
            const top = block.content.slice(0, keepChars);
            const bottom = block.content.slice(-keepChars);
            const truncatedCount = block.content.length - (keepChars * 2);

            return {
                ...block,
                content: `${top}\n\n... [TRUNCATED ${truncatedCount} CHARACTERS] ...\n\n${bottom}`,
            };
        });
    }
}