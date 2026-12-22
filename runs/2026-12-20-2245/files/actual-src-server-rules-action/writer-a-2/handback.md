# Hand-back 1 of 2: task A on `src/server/rules/action.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- every surviving mutant is killed by a new test: still not caught (Survived): src/server/rules/action.ts:116:19 Action.exec ConditionalExpression: typeof result === 'number' → false; still not caught (Survived): src/server/rules/action.ts:116:37 Action.exec StringLiteral: 'number' → ""; still not caught (Survived): src/server/rules/action.ts:140:19 Action.exec ConditionalExpression: typeof result === 'boolean' → false; still not caught (Survived): src/server/rules/action.ts:140:37 Action.exec StringLiteral: 'boolean' → ""; still not caught (NoCoverage): src/server/rules/action.ts:149:15 Action.exec ConditionalExpression: default: { break; } → default:; still not caught (NoCoverage): src/server/rules/action.ts:149:24 Action.exec BlockStatement: { break; } → {}; still not caught (Survived): src/server/rules/action.ts:190:13 Action.exec ConditionalExpression: default: break; → default:; still not caught (Survived): src/server/rules/action.ts:210:18 Action.exec OptionalChaining: this.options?.formula → this.options.formula; still not caught (Survived): src/server/rules/action.ts:222:17 Action.exec ConditionalExpression: typeof result === 'number' → false; still not caught (Survived): src/server/rules/action.ts:222:35 Action.exec StringLiteral: 'number' → ""; still not caught (Survived): src/server/rules/action.ts:239:11 Action.exec ConditionalExpression: default: break; → default:; still not caught (NoCoverage): src/server/rules/action.ts:259:7 Action.exec ConditionalExpression: default: break; → default:

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
