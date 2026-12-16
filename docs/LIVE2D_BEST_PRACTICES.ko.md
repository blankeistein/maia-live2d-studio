# LangCore v2 Live2D 레이어 구성과 웹 리깅

[简体中文](./LIVE2D_BEST_PRACTICES.md) · [English](./LIVE2D_BEST_PRACTICES.en.md) · [日本語](./LIVE2D_BEST_PRACTICES.ja.md) · **한국어**

이 문서는 초기 38파츠 LangCore v2 리그의 레이어 구성과 WebGL2 구현 대응을 정리합니다. 새 캐릭터 팩을 만들 때는 [신규 캐릭터 호환 체크리스트](./CHARACTER_COMPATIBILITY_CHECKLIST.ko.md), [최신 레이어 명세](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md), [4단계 분할 가이드](../scripts/nb3-batch-split/README.en.md)부터 확인하세요.

---

## 1. 레이어 분할 기준

### 얼굴과 표정
| 영역 | 레이어 | 점검 포인트 |
|---|---|---|
| **얼굴과 귀** | `face_base`, `ear_L`, `ear_R`, `nose` | 귀를 얼굴에서 분리합니다. `ParamAngleX`를 좌우로 돌렸을 때 반대쪽 귀가 뺨 뒤로 숨고 코가 얼굴 위를 자연스럽게 가로지르는지 확인합니다. |
| **눈 (한쪽 7레이어)** | `sclera`, `iris`, `highlight_sub`, `highlight_main`, `lashes_lower`, `lashes_upper`, `crease`, `closed` | 홍채와 하이라이트를 흰자(`sclera`)로 클리핑합니다. 하이라이트에 약간의 지연, 속눈썹 끝단에 미세 떨림을 주고, 고개를 돌린 상태에서 눈을 감아도 동공이 비치지 않는지 확인합니다. |
| **AIUEO 입** | `mouth_cavity`, `mouth_tongue`, `mouth_teeth`, `mouth_lip_open`, `mouth_closed` | 혀와 치아를 구강 내벽으로 클리핑합니다. 열림·미소·O/U·좌우 이동·볼 부풀리기를 단독으로, 또 머리 회전과 함께 점검합니다. |
| **눈썹** | `brow_L` / `brow_R` | `Y`(상하), `Angle`(기울기), `Form`(3차 베지어 아치·찡그림)으로 변형합니다. |

### 머리카락·의상·소품

- **머리카락과 머리 장식**: 뒷머리·앞머리·옆머리·바보털·양쪽 귀를 분리합니다. 끝단이 흔들려도 뿌리가 머리에 붙어 있는지, 뒷머리만 띄웠을 때 얼굴 뒤가 비지 않는지 확인합니다. LED 발광이 필요 없는 동물 귀는 `cat_ear_*` 대신 `head_fin_*`를 씁니다.
- **몸체와 의상**: 어깨에서 양팔을 분리하고, 가슴·스커트·리본이 따로 움직이도록 구성합니다. 고개를 숙였을 때 옷깃·목 그림자·턱의 겹침이 깨지지 않는지 확인합니다.

---

## 2. WebGL2 렌더러 대응

Studio는 Cubism SDK 없이 TypeScript + WebGL2로 동작합니다.

| 기술 | 참고 개념 | 구현 |
|---|---|---|
| **2.5D 렌더링** | Inochi2D / Inox2D / `@ikijs/engine` | [`webglRenderer.ts`](../src/engine/webglRenderer.ts)가 메시를 순서대로 그립니다. |
| **곡면·경로 변형** | Warp / Path Deformer | [`bezierWarp.ts`](../src/engine/bezierWarp.ts)가 4×4 곡면(볼·턱·뒷머리)과 1D 곡선(속눈썹·눈썹·입술)을 계산합니다. |
| **클리핑** | Clipping ID / Dynamic Masking | [`webglRenderer.ts`](../src/engine/webglRenderer.ts)가 스텐실 버퍼로 눈과 입 안쪽을 가립니다. |
| **2차 물리** | Physics3 진자 | [`physics.ts`](../src/engine/physics.ts)가 `MultiPendulumChain`(머리카락·눈 하이라이트·속눈썹·스커트·리본·선택형 꼬리)과 2D 바스트 스프링을 구동합니다. |
| **얼굴 추적·립싱크** | ARKit Blendshapes + One-Euro Filter | [`faceTracker.ts`](../src/engine/faceTracker.ts)가 MediaPipe 신호를 매핑하고 [`audioLipSync.ts`](../src/engine/audioLipSync.ts)가 음성으로 입을 움직입니다. |

빠른 검수에서는 기본 포즈와 좌우 회전을 비교하며 각 각도에서 눈 깜빡임, 입 벌리기, 상체 기울기를 확인합니다. 물리를 손보기 전에 목 이음새, 머리 뿌리, 반대쪽 눈, 입꼬리 틈부터 잡으세요.

---

## 3. 선택형 데이터 기반 9축 머리 (`head9Axis`) 스키마

`rig.json`에서 데이터 기반 3×3 머리 변형 그리드, 각도 연동 불투명도 페이드, 요(yaw) 각도 기반 그리기 순서 이동을 켤 수 있습니다. 필드가 없는 리그는 기본 3축 경로를 유지하며, **파라미터 → 머리**의 9축 토글은 캐릭터 전환 시 설정을 유지하되 미지원 리그에서는 3축 폴백 안내를 띄웁니다. 상세 검증 규칙은 [`parseRig.ts`](../src/characters/parseRig.ts)와 [`head9Axis.ts`](../src/engine/head9Axis.ts)를 참고하세요.

### 루트 `head9Axis`

- `version`: 선택, `1` 고정(기본 `1`).
- `parallaxScale`: 선택, `[0, 1]`(기본 `1`). 9축 활성 시 절차적 시차·원근 축소·볼 요 변형·가로 압축을 조절합니다(수작업 그리드와 겹치지 않게 하려면 `0`). 목 이음새 유지를 위해 목 추종과 머리 기울기(`ParamAngleZ`)는 유지됩니다.
- `groups`: `hair` / `head` / `face` / `accessory` 단위로 4×4 3차 베지어 그리드를 공유하며 머리 부착 파츠에만 적용합니다(대상 그룹에 유효한 머리 파츠가 1개 이상 필요).
  - `bounds`: 선택 캔버스 영역 `{ x, y, w, h }`. 생략하면 실제로 바인딩된 머리 파츠의 합집합 박스를 자동 계산합니다.
  - `exclude`: 선택, 공유 그리드에서 뺄 파츠 ID 목록.
- `parts`: 파츠 ID별로 로컬 `[0, 1] × [0, 1]` UV 공간의 4×4 그리드를 덮어씁니다(머리 부착 파츠만 허용).
- 각 그룹·파츠는 최대 9개 포즈(`center`, `left`, `right`, `up`, `down`, `upLeft`, `upRight`, `downLeft`, `downRight`)를 `{ dx: number[16], dy: number[16] }`(행 우선 픽셀 오프셋)로 지정합니다. 대각선 4모서리를 생략하면 `gx + gy - g0`로 합성됩니다.

### 파츠별 `angleOpacity`와 `zShiftByAngleX`

- `angleOpacity`: `{ x?: AxisRule, y?: AxisRule }`. 각 축에서 `minOpacity`(기본 `0`), `maxOpacity`(기본 `1`), 도(degree) 구간 `fadeInStart`/`fadeInEnd`, `fadeOutStart`/`fadeOutEnd`(일반 범위 `[-30, 30]`)를 지정합니다. 9축이 꺼지면 `(0°, 0°)`에서 평가됩니다.
- `zShiftByAngleX`: `{ neg?: number, pos?: number, threshold?: number }` (`threshold` 기본 `12°`, 범위 `[0, 30]`). `ParamAngleX <= -threshold` / `>= +threshold`일 때 `zIndex`에 `neg` / `pos`를 더하며, 3축 모드에서는 원래 `zIndex`로 돌아갑니다.

```json
{
  "head9Axis": {
    "version": 1,
    "parallaxScale": 0.4,
    "groups": {
      "face": {
        "exclude": ["nose"],
        "left":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "right": { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "up":    { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "down":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] }
      }
    },
    "parts": {
      "nose": {
        "left":  { "dx": [-4, "...16 values"], "dy": [0, "...16 values"] },
        "right": { "dx": [4, "...16 values"],  "dy": [0, "...16 values"] }
      }
    }
  },
  "parts": [
    {
      "id": "ear_L",
      "zShiftByAngleX": { "neg": 0, "pos": -20, "threshold": 12 },
      "angleOpacity": {
        "x": { "minOpacity": 0.2, "maxOpacity": 1, "fadeOutStart": 10, "fadeOutEnd": 28 }
      }
    }
  ]
}
```
