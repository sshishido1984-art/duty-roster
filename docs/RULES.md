# 条件（ルール）の仕組みと、新しい種類の追加方法

## 全体像

```
画面で設定する「条件」 = 条件の種類（js/rules.js に登録） + パラメータ + 必須/努力目標 + 重み
```

- 利用者は「条件」タブで、登録済みの種類から条件をいくつでも追加・複製・無効化できます。
- 同じ種類を、対象やパラメータを変えて何個でも重ねられます（例:「新人は休日当直に入れない」と「Aさんは毎週水曜に入れない」は、どちらも種類 `forbid`）。
- 条件の対象は、すべての種類で共通の「職員の絞り込み」（全員／タグ／タグ以外／個別）・「日の絞り込み」（平日・休日・祝日／曜日）・「勤務区分」で指定します。

### 保存形式

```json
{ "id": "r…", "type": "forbid", "enabled": true, "level": "hard", "weight": 8,
  "params": { "staff": { "mode": "tags", "tags": ["新人"], "ids": [] }, "types": ["holidayNight"], "dayFilter": { "kind": "any", "dows": [] } },
  "label": "", "memo": "" }
```

「条件」タブの「条件を書き出す／読み込む」で、条件だけを JSON でやり取りできます（部署間で条件セットを共有する用途）。

### 必須と努力目標

| | 自動作成での扱い | チェック結果での表示 |
|---|---|---|
| 必須（hard） | 破る割当は候補から外す | 赤（必須の条件の違反） |
| 努力目標（soft） | スコアに「重み × 違反の量」を足し、スコアが小さい案を選ぶ | 紫（努力目標の未達） |

基本の条件（職員の「担当する勤務」「月上限」、不可日・休・代休の日）は常に必須で、条件タブには出しません。

### 自動作成の流れ

1. **当直・日直の割当**：候補者の少ない枠から順に、必須を満たす人の中から `pickCost` の合計が最も小さい人を選ぶ（貪欲法）。
2. **改善**：担当者の付け替え・入れ替えで、スコア（未割当 + 努力目標の `penalty` × 重み）が下がる限り繰り返す（局所探索）。
3. 1〜2 を乱数を変えて既定20回行い、最良の案を採用する。
4. **代休の振り分け**：`compOffDemand` を持つ条件（連続勤務の上限）が「解消すべき区間」を返すので、区間内の通常出勤日から、代休の条件（`target: 'compOff'`）の必須を満たし、努力目標のスコアが最も良い日を選んで代休にする。区間が解消するまで繰り返す。

最適解（数学的に最良の当直表）は保証しません。

## 連続勤務の数え方

- **勤務日** ＝ 通常の出勤日（職員ごとの出勤曜日。祝日・施設休日・「休」・代休を除く） ＋ 当直・日直のある日
- 「当直明けの日も勤務日として数える」をオンにすると、平日当直・休日当直の翌日も勤務日になります。
- 判定には前月・翌月の保存済みデータ（当直・休・代休）を使います。翌月がまだ無い場合は、翌月を「通常どおり出勤」と仮定します。翌月にまたがる区間で今月内に代休を置けないときは「注意」として表示し、翌月の当直表を作るときに翌月の日へ代休を入れます。

> 注意：宿日直が労働基準法上の労働時間にあたるかどうかは、宿日直許可の有無などで扱いが変わります。何を「勤務日」に数えるかは、施設の就業規則・労務担当の判断に合わせて設定してください。このアプリは労務管理上の適否を判断しません。

## 組み込みの条件の種類

| id | 名前 | 対象 | 守り方 |
|---|---|---|---|
| sameDay | 同じ日の掛け持ち禁止 | 当直 | 必須/努力 |
| restInterval | 勤務間隔 | 当直 | 必須/努力 |
| windowMax | 回数の上限（月・連続N日間） | 当直 | 必須/努力 |
| minCount | 回数の下限 | 当直 | 必須/努力 |
| forbid | 入れない日・勤務 | 当直 | 必須/努力 |
| pairApart | 組み合わせの禁止 | 当直 | 必須/努力 |
| dayCoverage | その日に必要な人 | 当直 | 必須/努力 |
| balance | 回数の均等化 | 当直 | 努力 |
| spread | 勤務を詰めすぎない | 当直 | 努力 |
| wishes | 希望日を優先 | 当直 | 努力 |
| consecutiveWork | 連続勤務の上限（代休の自動振り分け） | 当直＋代休 | 必須/努力 |
| compOffWindow | 代休を取る時期 | 代休 | 必須/努力 |
| compOffDailyMax | 同じ日の代休の人数 | 代休 | 必須/努力 |
| compOffForbid | 代休にしない日 | 代休 | 必須/努力 |
| compOffPrefer | 代休に向いた日を優先 | 代休 | 努力 |

## 新しい種類を追加する（開発者向け）

`js/rules.js` の末尾付近に `register({...})` を1つ書き足すだけです。`params` に書いた項目から、設定画面の入力フォームが自動で作られます。画面側（app.js）の変更は不要です。

### パラメータの型

| type | 入力欄 | 値 |
|---|---|---|
| `int` / `number` | 数値（`min` `max`） | 数値 |
| `bool` | チェックボックス | true/false |
| `select` | 選択（`options: [{value,label}]`） | 文字列 |
| `types` | 勤務区分のチェック | `['holidayDay', …]`（空 = すべて） |
| `days` | 日の種類＋曜日 | `{kind:'any'|'weekday'|'holiday'|'special', dows:[0-6]}` |
| `staff` | 職員の絞り込み | `{mode:'all'|'tags'|'notTags'|'staff', tags:[], ids:[]}` |
| `dates` | 日付のリスト | `['2027-01-15', '12-29']` |

### 実装するメソッド（必要なものだけ）

当直の条件（`target: 'duty'`、既定）:

| メソッド | 役割 |
|---|---|
| `check(v, staffId, slot, p)` | その人をその枠に入れたら破れる場合、理由の配列を返す（1人ずつの判定） |
| `penalty(v, p)` | 当直表全体の悪さ（努力目標のスコア） |
| `pickCost(v, staffId, slot, p)` | 自動作成で候補者を選ぶときの加点・減点（小さいほど選ばれやすい） |
| `finalIssues(v, p)` | 完成後に判定する違反 `[{key?, staffId?, message, level?}]` |
| `compOffDemand(v, staffId, p)` | 代休で解消すべき区間 `[{start, end, len, max}]` |

代休の条件（`target: 'compOff'`）:

| メソッド | 役割 |
|---|---|
| `checkCompOff(v, staffId, date, p)` | その日を代休にしたら破れる場合、理由の配列を返す |
| `costCompOff(v, staffId, date, p)` | 代休日を選ぶときの加点・減点（努力目標用） |

`v`（いまの割当状況を読む窓口）でよく使うもの: `v.staff(id)` `v.staffList` `v.list(id)`（その人の勤務。前後の月を含む） `v.monthList(id)` `v.assignedTo(slotKey)` `v.slotsOnDate(date)` `v.days` `v.wishes(id)` `v.workRuns(id, p)` `v.compOffOn(date)` `v.leaveOn(date)` `v.holidayWork(id)` `v.dayInfo(date)`。詳細は `js/scheduler.js` の `makeView` を参照してください。

### ひな形

```js
register({
  id: 'nightAfterHoliday',             // 保存データに残るので、後から変えない
  name: '休日勤務の翌日の当直禁止',
  description: '休日の日直・当直の翌日に、平日当直を入れないようにします。',
  example: '日曜の日直の翌日（月曜）の当直には入れない',
  levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
  params: [STAFF_PARAM],
  summary: (p, h) => describeStaff(p.staff, h) + 'は、休日勤務の翌日に平日当直を入れない',
  check(v, id, slot, p) {
    if (slot.type !== 'weekdayNight' || !matchStaff(p.staff, v.staff(id))) return [];
    const prev = v.list(id).find((a) => a.dayNum === slot.dayNum - 1 && a.day.isHoliday);
    return prev ? ['前日が休日勤務'] : [];
  },
});
```

追加したら `test/run-tests.js` にテストを足し、`node test/run-tests.js` で確認してください。
