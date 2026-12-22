# Hand-back 1 of 2: task A on `src/CronExpressionParser.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- every surviving mutant is killed by a new test: still not caught (Survived): src/CronExpressionParser.ts:519:21 CronExpressionParser.#validateRange ConditionalExpression: !isNaN(min) && !isNaN(max) → true; still not caught (Survived): src/CronExpressionParser.ts:519:21 CronExpressionParser.#validateRange LogicalOperator: !isNaN(min) && !isNaN(max) → !isNaN(min) || !isNaN(max); still not caught (Survived): src/CronExpressionParser.ts:580:20 CronExpressionParser.#parseRange UnaryOperator: +val → -val; still not caught (Survived): src/CronExpressionParser.ts:586:45 CronExpressionParser.#parseRange.<anonymous> Regex: /^\d+$/ → /\d+$/; still not caught (Survived): src/CronExpressionParser.ts:586:45 CronExpressionParser.#parseRange.<anonymous> Regex: /^\d+$/ → /^\d+/; still not caught (Survived): src/CronExpressionParser.ts:292:11 CronExpressionParser.#parseHashed.<anonymous> LogicalOperator: min && max → min || max; still not caught (Survived): src/CronExpressionParser.ts:307:16 CronExpressionParser.#parseHashed.<anonymous> LogicalOperator: min && max → min || max

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
