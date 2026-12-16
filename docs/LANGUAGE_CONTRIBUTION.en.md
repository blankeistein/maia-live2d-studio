# Language Contribution Protocol

[简体中文](./LANGUAGE_CONTRIBUTION.md) · **English**

Status: a proposal for the maintainers; they decide before it takes effect.

## 1. Purpose

- Chinese stays the primary language of user-facing documentation.
- Every document keeps a complete English mirror so international contributors and AI agents can work on it.
- Translation PRs must not damage localization data or remove an existing language version.

## 2. Language scope

- Documentation languages: Simplified Chinese (canonical, required), English (required mirror), Japanese / Korean (optional, accepted only as complete mirrors).
- UI locales (zh-CN / zh-TW / en / ja / ko) are product data; see section 6.

## 3. Location and naming

- Chinese canonical: `NAME.md`
- English mirror: `NAME.en.md`
- Other languages: `NAME.ja.md`, `NAME.ko.md`, `NAME.zh-TW.md`
- README: root `README.md` (Chinese) + `README.en.md` (English); other languages live in `docs/README.<lang>.md` and are reached through the language bar.
- A mirror stays in the same directory as its canonical. A translation must not move the canonical file.

## 4. Language bar

Every translated document has one line after the title:

`**简体中文** · [English](./NAME.en.md) · [日本語](./NAME.ja.md)`

- The current language is bold; the others are links.
- List only files that exist. Never link a missing file.
- All versions of one document carry the same bar, in the fixed order zh, en, ja, ko.

## 5. Content rules

- A mirror is the full document, not a summary. No section may exist in one language only.
- Proper nouns: on first mention a character name may read `LangCore (语核酱)`.
- Do not translate: code identifiers, URLs, anchors, parameter IDs, protocol names, creator credits.
- JSON / YAML examples: translate human-readable values only (for example a sample `"name"`), never keys.
- Copyright and license notices (`LICENSE.md`, rights statements) are not translated without the rights holder's approval.
- Machine translation is allowed as a draft, but the PR must say so and a fluent speaker must review it.

## 6. Locale data is not documentation

- `src/i18n/*`, `*I18n.ts`, `labelZh` / `nameZh`, character-pack i18n and rig part names are product localization data.
- A translation PR must not edit them. Changing UI languages is a product change that needs its own review.
- Never replace or delete a Chinese locale entry with English.

## 7. Sync and review

- When the canonical changes, update the mirror in the same PR; if that is not possible, open a tracking issue.
- Review: one reviewer fluent in the target language checks meaning, one maintainer checks structure.
- One PR handles one language concern.

## 8. Contribution flow

1. Open an issue (label `language`) naming the document and target languages.
2. Branch from `main` as `<lang>/<doc>`.
3. Translate, keep the structure, run the link check.
4. The PR links that issue, lists the languages and declares any machine translation.
5. Maintainers merge. The canonical version is always authoritative.

## 9. Code of conduct

- Chinese is the project's primary language; English is the working bridge. Neither replaces the other.
- Never mock anyone's language level. Corrections cite the canonical.
- Never delete another contributor's language version.
- Wording disputes are settled by maintainers, with the canonical version as the reference.

## 10. PR checklist

- [ ] Complete mirror, no missing sections
- [ ] Language bar correct
- [ ] No localization data touched
- [ ] Links resolve, anchors unchanged
- [ ] Machine translation declared and reviewed
