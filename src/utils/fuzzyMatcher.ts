export class FuzzyMatcher {
    private distance(a: string, b: string): number {
        const matrix:number[][]= Array.from(
            { length: b.length + 1 },
            () => Array(a.length+1).fill(0)
        );
        for (let i = 0; i <= b.length; i++) {
            matrix[i][0] = i;
        }

        for (let j = 0; j <= a.length; j++) {
            matrix[0][j] = j;
        }

        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                } else {
                    matrix[i][j] = Math.min(
                        matrix[i - 1][j - 1] + 1,
                        matrix[i][j - 1] + 1,
                        matrix[i - 1][j] + 1
                    );
                }
            }
        }
        return matrix[b.length][a.length];
    }

    matches(
        query: string,
        target: string
    ): boolean {
        query = query.toLowerCase().trim();
        target = target.toLowerCase().trim();

        // Exact match
        if (query === target) {
            return true;
        }

        // Only allow "contains" matching if the lengths are very close (typos/prefixes within length difference of 2)
        if (Math.abs(query.length - target.length) <= 2 && (query.includes(target) || target.includes(query))) {
            return true;
        }

        // Levenshtein distance check (max edit distance of 2 for typos)
        const score = this.distance(query, target);
        return score <= 2;
    }
}