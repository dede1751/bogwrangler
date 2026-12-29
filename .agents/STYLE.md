## Code Style

Prefer simple, short variable names. Avoid acronyms and abbreviations if possible. Use
the same word for the same thing in the whole repository.

Prefer plain functions and plain objects. Use a class only for something that has state
and a lifetime, or for an error type. Do not change an argument: return a new value.
Keep calculations separate from input and output, so that they can be tested alone.

Ensure that your code has no pointless functions that could have been inlined. Always
prefer inlining code to extracting it into a helper if it only has one consumer. Reuse
code as much as possible, where it makes sense. Search the repository for an existing
helper before you write one, and for an existing dependency before you add one.

You MUST NOT repeat string or number constants throughout the code. Define a constant for
them, and export it if other modules need it. Search the repository first, since the
constant can already exist.

Let TypeScript infer types inside a function. Write the types of exported functions when
they are not obvious. Prefer a union of literals to a plain `string`. Avoid `any`: check a
value from outside at the boundary, and give it a type there. Use `as` and `!` only when
the compiler cannot know what you know. If the reason is not visible, comment it.

Prefer `const`, early returns and array methods to flags and nested blocks. Use a loop when
it is easier to read. Export only what another module uses.

Strictly implement what was required. Do not add options, layers or fallbacks for cases
that do not exist yet.

### Use comments sparingly

Follow the repository's coding style. Comment an exported function, type or field only
when its name and types do not explain it. Use at most 2 lines for a comment, and prefer
one-liners. Comments in the middle of an implementation are okay, but only if they are
necessary to understand it. Say why the code does something, not what it does. Never
describe the change you made: that belongs in the commit.

Write all comments and all text in simple English, ASD-STE100.

## Errors

Never swallow an error. An empty `catch` needs a comment that says why the code can go on
without the result. Await or return every promise. Mark it with `void` only if its errors
are handled elsewhere.

Fail early on input that you do not understand. Keep errors short but descriptive: say what
is wrong, and what the user can do about it if they will read it. When you catch an error
to throw a better one, log the original or pass it as the `cause`.

## Testing

Add tests only when necessary. New code should have coverage, but only if there are
meaningful examples to use. Avoid tests that only increase the coverage numbers.

Start a bug fix with a test that fails without the fix.

Take inputs from specifications or from the documented format, so that the values are
realistic. Never copy personal data into a test. Assert the output that the specification
or the rule gives, not the output that the code returns.

When you write code, keep testing in mind. Pass external systems such as the network, the
clock and the disk as arguments where a test must replace them. Test behaviour through the
public function, not through its internals. Name a test after the behaviour it checks.

## Validating

Run the linter on every change, and fix what it finds. Disable a rule only on one line, with
a comment that says why. Leave slow checks, such as the image build, to the GitHub CI unless you changed what they
check.
