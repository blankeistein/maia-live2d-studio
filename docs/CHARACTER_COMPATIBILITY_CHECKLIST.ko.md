# 신규 캐릭터 호환 체크리스트

[简体中文](./CHARACTER_COMPATIBILITY_CHECKLIST.md) · [English](./CHARACTER_COMPATIBILITY_CHECKLIST.en.md) · [日本語](./CHARACTER_COMPATIBILITY_CHECKLIST.ja.md) · **한국어**

새 캐릭터 팩을 배포하기 전에 아래 항목을 확인하세요. 정확한 필드, 파츠 역할, 제한값은 링크된 소스 코드를 기준으로 합니다.

## 1. `rig.json` 데이터 계약

- [ ] `"schema": 2`, 논리 캔버스 크기, 픽셀 기준 `pivot`/`bounds`, 상대 PNG 경로(저장소 내장 팩은 `./characters/<id>/parts/<part>.png`, 독립 `?pkg=` 팩은 `./parts/<part>.png`)를 선언했습니다.
- [ ] 선택 기능은 엔진 추측에 맡기지 않고 `rig.json`에 명시했습니다(지원 필드는 [`parseRig.ts`](../src/characters/parseRig.ts)와 [`types.ts`](../src/characters/types.ts) 참고).
- [ ] 참조한 모든 파츠 PNG가 실제로 존재하며, 네이티브 투명 RGBA(불투명 배경이나 가짜 체커보드 없음)이고 논리 캔버스 좌표와 일치합니다.

## 2. 파츠 역할과 그룹

- [ ] [`partRole.ts`](../src/engine/partRole.ts)의 표준 역할 이름을 사용하며 구형 호환 별칭에 의존하지 않습니다(일반 동물 귀는 `head_fin_*`, LED 발광이 필요할 때만 `cat_ear_*`).
- [ ] 각 파츠의 `group`을 의도에 맞게 지정하고 [`outfitAccessories.ts`](../src/characters/outfitAccessories.ts)를 확인해 탈착형 의상 소품과 신체 파츠가 섞이지 않도록 했습니다.

## 3. 팩 메타데이터와 라이선스

- [ ] `src/characters/<id>/pack.json`에 `license`, `assetBase`, `avatar`와 `src/i18n/`에 맞춘 다국어 `i18n` 항목을 채웠습니다.
- [ ] `public/characters/<id>/LICENSE.md`를 추가하고 [`ASSETS_LICENSE.md`](./ASSETS_LICENSE.md)와 일치하는 저작권·이용 조건을 적었습니다.

## 4. 엔진 중립성

- [ ] `src/engine/`에 캐릭터 ID, 팩 경로, 특정 캐릭터 전용 우회 코드, `src/characters/` 런타임 import를 넣지 않았습니다(`../characters/types` 타입 전용 import만 허용).
- [ ] `src/engine/`이나 공용 문서를 고치기 전에 전혀 다른 캐릭터에도 그대로 통하는지 확인하고, 그렇지 않으면 `rig.json`으로 옮겼습니다.
- [ ] 필드나 역할을 확장할 때는 소스 코드만 갱신하고 문서는 링크로 연결하며, 자주 바뀌는 상수나 목록을 본문에 복사하지 않습니다.

## 5. 검증

- [ ] `npm run check:packs`, `npm test`, `npm run build`가 모두 통과합니다.
- [ ] 기본 포즈, 머리 최대 회전·기울기, 눈 깜빡임과 입 모양, 양팔 흔들림, 의상·꼬리 물리, 액세서리 토글, 모바일 화면 상단 여백을 육안으로 확인했습니다.
