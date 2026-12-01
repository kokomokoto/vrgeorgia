# Add a regression issue

Use this when a bug comes back, or when agents report a new repeatable failure.

## Steps

1. Pick next free `REG-XXX` id in `CHECKLIST.md`
2. Append a section to `CHECKLIST.md`:

```markdown
## REG-XXX — Short title

- **Symptom:** what users/agents see
- **Verify:** exact route/steps (local and/or prod)
- **Pass:** measurable success
- **Guard:** what not to break / root-cause hint
```

3. Add a short entry at the top of `HISTORY.md`:

```markdown
## YYYY-MM — Title (REG-XXX)

- **Seen:** ...
- **Cause:** ...
- **Fix / Guard:** ...
```

4. Keep it short. If it is a one-off typo, do **not** add it.

## Good vs bad

Good:
- Upload fails after media provider change
- Tour blank because of CORS
- Draft persists without Save

Bad:
- "Something weird on homepage once"
- Full chat transcript paste
