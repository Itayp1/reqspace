# Find & Replace ו-Bulk edit בקולקציה / תיקייה: spec

סטטוס: spec עם החלטות הבעלים (2026-12-11) ותוצאות בדיקת השימושיות. Prototype: `docs/plans/find-and-replace-prototype.html` (מתוחזק בנפרד, מקור האמת הוויזואלי).

---

## 0. החלטות

### החלטות הבעלים (2026-12-11)

| # | נושא | החלטה |
|---|---|---|
| D-1 | Undo | **אין undo.** רק חלון אישור שמציג ספירות, מה הרסני, ו-"This cannot be undone". |
| D-2 | Tabs עם שינויים לא שמורים | ההחלפה נשמרת בשרת; ה-tab מקבל banner ("Load new version" / "Keep my edits"), גם אצל אותו משתמש. |
| D-3 | Scope | **בקשות בלבד.** ה-auth וה-scripts של תיקיות ושל ה-collection לא משתנים לעולם, באף פעולה (טקסט או מבנית), בין שהפעולה רצה על collection ובין שעל תיקייה. הפעולה עדיין יורדת רקורסיבית לבקשות שבתתי-התיקיות. |
| D-4 | Modes | פעולה מבנית עם key (headers, query, שדות form ב-body) נקראת **"Add or set"**; המשתמש בוחר "Replace or create" (**ברירת מחדל**) או "Replace existing only". |
| D-5 | שורות disabled | נכללות, מסומנות "disabled" ב-preview. Add or set על key מכובה מעדכן ומשאיר אותו מכובה. |
| D-6 | SOAP + Reset headers | שומר `Content-Type` ו-`SOAPAction`, עם checkbox למחוק גם אותם. |
| D-7 | סוגי Set auth | Inherit, None, Bearer, Basic, API Key. |
| D-8 | סודות | נכללים בחיפוש טקסט, ממוסכים ב-preview. |
| D-9 | Match options | Match case, Whole word, Regex. |
| D-10 | Body מבני | Add or set / Remove של שדות ב-form-data וב-urlencoded בלבד. |
| D-11 | Scripts מבני | Clear script, ו-Add snippet במיקום שנבחר בשלושה כפתורים: At the start / **At the end (ברירת מחדל)** / Replace the script. |
| D-12 | viewer | לא רואה את הפיצ'ר בכלל (תפריט, קישורים בעורך, Ctrl+K). |
| D-13 | Forks | מותר, עם אזהרה. |
| D-14 | v1 | בלי קיצור מקלדת חדש; בלי חיפוש בשמות, description ו-collection variables. |
| D-15 | בדיקות | קובץ חדש אחד מאושר: `server/src/tests/findReplace.test.ts`. כל השאר בקבצים קיימים. |

### מה בדיקת השימושיות קבעה

| # | נושא | החלטה |
|---|---|---|
| U-1 | נקודות כניסה בעץ | שני פריטים בתפריט של collection ושל folder: **"Find and replace…"** (טקסט) ו-**"Bulk edit…"** (set/add/remove/reset). שניהם פותחים **אותו דיאלוג** עם שני tabs, כל אחד על ה-tab שלו. |
| U-2 | קישור הקשרי בעורך | בכל sub-tab של עורך הבקשה (Params, Headers, Authorization, Body, Pre-request Script, Tests) קישור "**Bulk edit <target> in <folder>…**" שפותח את הדיאלוג על tab Bulk edit, עם היעד מסומן וה-scope = התיקייה של הבקשה (או ה-collection אם הבקשה בשורש). |
| U-3 | Global search | ב-Ctrl+K (`GlobalSearchModal`) פריט "**Find and replace in <collection>…**" שפותח את הדיאלוג על tab Find and replace. |
| U-4 | שם הפעולה | "Add or set" (לא "Set value"); ברירת מחדל "Replace or create". |
| U-5 | מיקום snippet | שלושה כפתורים (segmented), At the end כברירת מחדל. |
| U-6 | Escape | Escape (וגם X / לחיצה מחוץ לדיאלוג) לא זורק בשקט טופס ממולא: אם יש Find/Replace/ערכים שהוזנו, שואל "Discard your changes?". טופס ריק נסגר מיד. |
| U-7 | Connection requests | פעולות Headers חלות גם על בקשות connection ששולחות את שורות ה-Headers. |

---

## 1. מה הבעלים ביקש (בקצרה)

- קליק ימני על collection או תיקייה -> החלפת ערכים בכל הבקשות שבה.
- יעדים: URL, Auth, Headers, Body, Query, Pre script, Post script, All.
- Find + Replace עם ספירת matches לפני ההחלפה ו-Replace All, כמו ב-VS Code.
- פעולות "מבניות": Auth = לקבוע סוג הזדהות; Query/Headers = לקבוע key + value ("החלף" או "החלף והוסף אם לא קיים") ו-reset all. headers שנוצרים מ-Auth לא מושפעים.

---

## 2. איך הנתונים שמורים היום (מה שה-spec נשען עליו)

| נושא | איפה בקוד | מה חשוב לפיצ'ר |
|---|---|---|
| Collection | `server/src/db/sql-models/index.ts` (`SqlCollection`) | יש לה `auth`, `preRequestScript`, `testScript`, `variables`. **הפיצ'ר לא משנה אותה (D-3).** |
| Folder | שם (`SqlFolder`) | `parentFolderId` (עץ מקונן), `auth`, `preRequestScript`, `testScript`. **הפיצ'ר לא משנה אותה (D-3)**; משמשת רק לקביעת ה-scope. |
| Request | שם (`SqlRequest`) | `url`, `params`, `headers`, `auth` (סודות sealed at rest), `body`, `settings`, `preRequestScript`, `testScript`, `version` (compare-and-set), `updatedBy`/`updatedBySession`. |
| שורת key/value | `client/src/store/requestStore.ts` (`KeyValueItem`) | `key`, `value`, `enabled`, `description`, `type: 'text'|'file'`. שורות disabled נשמרות. |
| URL מול Query | `client/src/utils/urlParams.ts`, `client/src/components/request/UrlBar.tsx:197-226` | **ה-query שמור פעמיים**: בתוך `url` וגם ב-`params`. שינוי URL מפרסר מחדש את params; שינוי params בונה מחדש את ה-URL (`buildUrlWithParams`, רק שורות enabled, `encodeURIComponent`). בשליחה (`client/src/utils/prepareRequest.ts:93-95`) params מתווספים רק כשאין `?` ב-URL. |
| Path variables | `settings.pathVariables` | ערכים ל-`:name` ב-path; צריך סנכרון כשה-URL משתנה. |
| Auth | `RequestAuth` ב-`requestStore.ts:35`; `server/src/schemas/collections.schemas.ts:4` | `none`, `inherit`, `bearer`, `basic`, `apikey`, `oauth2`, `ntlm` (קריאה בלבד), ובשרת גם `header`. |
| ירושת Auth | `client/src/utils/requestAuth.ts` (`resolveInheritedAuth`) | `inherit` = התיקייה הקרובה שאינה inherit, אחר כך ההורים, אחר כך ה-collection. ב-UI: "Inherit auth from parent". |
| Headers שנוצרים אוטומטית | `requestAuth.ts:62`, `prepareRequest.ts:97-155`, `RequestEditor.tsx:229-239` | `Authorization`, API key ב-query, `Content-Type` לפי body mode, `Cookie`, כתיבות scripts: נוצרים בזמן שליחה בלבד, לא נשמרים. Reset לא נוגע בהם מעצם המבנה. |
| Headers שמורים ש"נראים אוטומטיים" | `server/src/utils/wsdlImport.ts:1037`, `UrlBar.tsx:204` (cURL paste) | בקשות SOAP מ-WSDL שומרות `Content-Type` ו-`SOAPAction` כשורות רגילות (מכאן D-6). |
| Body | `RequestBody` ב-`requestStore.ts:25`; `requestBodySchema` | `none`, `raw` (+`rawLanguage`), `form-data`, `urlencoded`, `binary`, `graphql`. SOAP = `raw` + `xml` + `settings.schema`. |
| Scripts | `preRequestScript`, `testScript` | שרשרת: collection -> תיקיות -> request (`prepareRequest.ts:39`). טאבים: "Pre-request Script", "Tests" (= "Post script"). |
| בקשות connection | `client/src/components/request/ConnectionEditor.tsx` | `method` = `WS`/`SOCKETIO`/`SSE`/`KAFKA`; `url` (Kafka: brokers), `body.raw` = ההודעה, הגדרות ב-`settings.connection`. ב-Kafka ה-headers הם `settings.connection.kafkaHeaders` (טקסט), לא שורות `headers`. אין gRPC. |
| הרשאות | `checkPermission` ב-`server/src/routes/collections.ts:75`, `forRole` ב-`CollectionExplorer.tsx:234` | role של workspace שיכול רק לרדת ע"י `collection.roles`. |
| קונפליקטים | `RequestRepository.update` (`baseVersion`, `StaleVersionError`), `client/src/components/common/SocketSync.tsx:221-255` | tab נקי מתעדכן בשקט; tab מלוכלך של אחר מקבל conflict banner; **גרסה של אותו user+session לא נחשבת קונפליקט** (נדרסת בשקט). WSDL refresh פתר עם תג `_wsdlRefresh` ו-`useRefreshBanner` (מכאן D-2). |
| עדכון מרובה קיים (prior art) | `POST /schemas/:id/refresh/preview` + `/apply` ב-`routes/collections.ts:637-889`, `server/src/utils/wsdlRefresh.ts` | preview בזיכרון, apply בטרנזקציה, drift -> 409, emit עם תג, audit אחד, `syncForksAsync`. |
| חיפוש קיים | `client/src/components/common/GlobalSearchModal.tsx` (Ctrl+K), sidebar filter | לפי שם בלבד. נקודת הכניסה של U-3. |
| Forks | `server/src/routes/forks.ts:1-28` | replace ב-fork מנתק את הבקשות שהשתנו מ-auto-sync. |
| Refresh WSDL | `settings.schema.generated` (hash) | replace בבקשת SOAP הופך אותה ל-"edited" ב-Refresh הבא. |

---

## 3. איפה התיאור לא מדויק / מה הוספתי

1. **"All" לא עובד עם פעולות מבניות** -> All קיים רק ב-Find and replace (טקסט).
2. **Query ו-URL הם אותו מידע** -> המנוע תמיד מסנכרן `url` ו-`params`.
3. **"Inherit from collection" = "Inherit auth from parent"** -> שם קיים ב-UI, וה-preview מראה מאיפה תירש כל בקשה.
4. **headers של auth לא מושפעים מעצם המבנה**, אבל יש headers שמורים "אוטומטיים" (SOAP, cURL) -> D-6.
5. **OAuth 2.0 / NTLM** לא ניתנים ל-Set (D-7).
6. **"Post script" = טאב "Tests"**.
7. **לתיקיות ול-collection יש auth ו-scripts משלהן** -> לא משתנים (D-3). המשמעות: החלפה של token שמוגדר רק ב-auth של תיקייה לא תמצא אותו; ה-dialog מציין זאת כשאין תוצאות (סעיף 10).
8. **disabled, סודות, match options** -> D-5, D-8, D-9.
9. **`{{var}}`** -> החיפוש על הטקסט השמור; אזהרה על משתנה לא מוגדר (`client/src/utils/missingVariables.ts`).
10. **אין undo** -> חלון אישור מפורט (סעיף 9).
11. **Tabs מלוכלכים אצל אותו משתמש** נדרסים היום בשקט -> D-2.
12. **כמו VS Code** -> Replace בודד, Replace in this request, Dismiss.
13. **הרשאות, atomicity, concurrency, forks, WSDL** -> סעיף 9.

---

## 4. נקודות כניסה (U-1, U-2, U-3)

- **תפריט העץ** (קליק ימני, `ActionMenu` של שלוש הנקודות, long-press במגע) של collection (`CollectionExplorer.tsx:776`) ושל folder (`CollectionExplorer.tsx:538`), אחרי "Edit settings":
  - "Find and replace…" (`testId: context-menu-find-replace`) -> הדיאלוג על tab **Find and replace**.
  - "Bulk edit…" (`testId: context-menu-bulk-edit`) -> הדיאלוג על tab **Bulk edit**.
- **קישור בעורך הבקשה** (`client/src/components/request/RequestEditor.tsx`): בכל sub-tab קישור טקסט קטן "Bulk edit <target> in <folder>…" (למשל "Bulk edit headers in v2…"), שפותח את tab Bulk edit עם היעד מסומן, ו-scope = התיקייה של הבקשה (או ה-collection אם היא בשורש). sub-tab -> יעד: Params -> Query, Headers -> Headers, Authorization -> Auth, Body -> Body, Pre-request Script -> Pre-request Script, Tests -> Tests. לא מוצג ב-tab לא שמור (אין `collectionId`) ולא ב-Settings / Comments.
- **Global search (Ctrl+K)** (`GlobalSearchModal.tsx`): כשהחיפוש מתאים לשם של collection, פריט "Find and replace in <collection>…" שפותח את tab Find and replace על ה-collection.
- **viewer** לא רואה אף אחת מנקודות הכניסה (`forRole` / `canEdit`) (D-12).
- אין קיצור מקלדת חדש (D-14); Ctrl+K הוא הקיים.
- כותרת הדיאלוג: "Orders API › v2" (breadcrumb של ה-scope). אין החלפת scope בתוך הדיאלוג.

## 5. Scope (D-3)

- **Collection:** כל הבקשות בכל עומק.
- **Folder:** כל הבקשות בתיקייה ובכל תתי-התיקיות שלה (לפי `parentFolderId`).
- **רק בקשות משתנות.** ה-auth וה-scripts של תיקיות ושל ה-collection לא נקראים לחיפוש ולא נכתבים, באף tab.
- מחוץ ל-scope תמיד: environments, globals, collection variables, שמות, descriptions, comments, saved responses, history (D-14).

## 6. הדיאלוג: שני tabs

בכל tab בחירת יעד. Find and replace: `URL · Query · Headers · Auth · Body · Pre-request Script · Tests · All`. Bulk edit: `Query · Headers · Auth · Body · Pre-request Script · Tests` (אין URL ואין All). מעבר בין tabs שומר את מה שהוזן בכל אחד.

**Escape (U-6):** Escape, X או לחיצה מחוץ לדיאלוג כשיש ערכים שהוזנו -> "Discard your changes?" (Discard / Keep editing). טופס ריק נסגר מיד. Escape בתוך חלון האישור סוגר רק את חלון האישור.

### 6.1 Tab "Find and replace" (טקסט, כמו VS Code)

- שדה Find, שדה Replace, ושלושה toggles: Match case (`Aa`), Whole word (`ab`), Regex (`.*`) (D-9).
- חיפוש עם debounce ~300ms: "**N matches in M requests**" (aria-live). Find ריק = אין תוצאות. Replace ריק = מחיקת הטקסט שנמצא.
- **Preview** מקובץ לפי בקשה (שם, method badge, breadcrumb): שורה לכל match עם השדה (`Headers › Authorization (value)`), ~40 תווים של הקשר, הישן מחוק והחדש מודגש. שורה מכובה מסומנת "disabled" (D-5); ערך סודי ממוסך (D-8).
- פעולות: **Replace All** (ראשי, עם חלון אישור); **Replace in this request** (עם חלון אישור); **Replace** על match בודד (בלי חלון); **Dismiss (X)** על match או בקשה; לחיצה על בקשה פותחת אותה ב-tab בלי לסגור את הדיאלוג.
- Regex: תחביר JavaScript, `$1`/`$&`. regex לא תקין -> שגיאה ליד השדה, 0 matches.
- עד 500 matches ברשימה, אחר כך "Show more"; הספירה תמיד מלאה.

### 6.2 Tab "Bulk edit" (מבני)

- טופס קטן לפי היעד, ומתחתיו preview: "**Will change M of K requests**", רשימת הבקשות שישתנו (לפני -> אחרי), ורשימה מקופלת "Unchanged" עם הסיבה (כבר בערך הזה; אין key כזה ב-Replace existing only; סוג בקשה לא רלוונטי).
- פעולה עם key נקראת **Add or set**, עם בורר: **Replace or create** (ברירת מחדל) / **Replace existing only** (D-4).
- כפתור **Apply to M requests**, תמיד דרך חלון אישור. אין Replace בודד; יש Dismiss לבקשה.

## 7. התנהגות לפי יעד (בקשות בלבד)

### URL (Find and replace בלבד)
- על כל `url` (host, path, query, hash). אם החלק אחרי `?` השתנה, `params` מחושב מחדש: שורות enabled לפי ה-URL החדש, **שורות disabled נשמרות** (merge; לא `parseUrlParams` כמו שהוא). אם `:name` נוסף/נעלם ב-path, `settings.pathVariables` מסונכרן (שומר ערכים של שמות שנשארו).
- Kafka: רשימת brokers, טקסט רגיל.

### Query
- Find and replace: key ו-value של שורות `params` (כולל disabled), ואז URL נבנה מחדש.
- Bulk edit:
  - **Add or set** key = value: Replace or create / Replace existing only. key case-sensitive; כל המופעים מתעדכנים; disabled נשארת disabled (D-5); שורה חדשה נוספת enabled.
  - **Remove** key (כל המופעים, כולל disabled).
  - **Reset all**: מוחק את כל שורות params ואת ה-query מה-URL (ה-hash נשמר).
- סנכרון URL מהשורות ה-enabled. **סיכון ידוע:** `buildUrlWithParams` מקודד `{{var}}` ל-`%7B%7B...%7D%7D`; המנוע מתנהג בדיוק כמו העורך (לבדוק במימוש).

### Headers
- חל על בקשות HTTP ועל בקשות connection ששולחות את שורות ה-`headers` (U-7), כפי שאומת במימוש: SSE תמיד, WS רק כאשר `wsAuthType === 'headers'`. Socket.IO ו-Kafka לא שולחים אותן -> Unchanged עם הסיבה.
- Find and replace: key ו-value של השורות השמורות.
- Bulk edit:
  - **Add or set** header: Replace or create / Replace existing only. **key case-insensitive**; כל השורות עם השם מתעדכנות; disabled נשארת disabled.
  - **Remove** header by name.
  - **Reset all**: מוחק את כל השורות השמורות.
- לא מושפע (לא שמור): `Authorization` מ-Auth, API key, `Content-Type` לפי body mode, `Cookie`, headers מ-scripts. משפט אחד מתחת ל-Reset מציין זאת.
- בקשות SOAP (`settings.schema`): Reset all **שומר** `Content-Type` ו-`SOAPAction`; checkbox "Also remove SOAP headers (Content-Type, SOAPAction)", כבוי (D-6). Remove / Add or set לפי שם עובדים עליהם כרגיל.

### Auth
- Find and replace: כל שדות המחרוזת של ה-auth של הבקשה (bearer token/prefix, basic username/password, apikey key/value, oauth2, ntlm). סודות ממוסכים (D-8).
- Bulk edit: **Set auth**:
  - סוגים (D-7): `Inherit auth from parent`, `No Auth`, `Bearer Token` (token, prefix אופציונלי), `Basic Auth` (username, password), `API Key` (key, value, in header/query). שדות הערכים ב-`VariableInput`, מעודדים `{{variable}}`.
  - **Filter:** "Only requests whose auth is currently: [Any | Has own credentials | Inherit | None | Bearer | Basic | API Key | OAuth 2.0]" (ברירת מחדל Any). `Has own credentials` = כל סוג שאינו Inherit ואינו None (bearer, basic, apikey, oauth2, ntlm וכו'), כך ש-"No Auth" לא נכלל (סבב שימושיות 3).
  - Preview: לפני -> אחרי; עבור Inherit: "will use: Basic (from folder v2)" לפי `resolveInheritedAuth` על התיקיות וה-collection כמו שהן (לא משתנות).
  - בקשות connection לא מושפעות מ-Set auth (Unchanged: "connection request").
  - Remove auth = Set `No Auth`.

### Body
- Find and replace: `raw` (כל השפות, כולל SOAP XML ו-JSON), `graphql.query`, `graphql.variables`, key/value של שורות text ב-`formData` וב-`urlencoded` (כולל disabled). לא: שורות file, `binary`, `rawLanguage`. connection: `body.raw`. החיפוש על הטקסט כפי שהוא בעורך.
- Bulk edit (D-10), ל-form-data ו-urlencoded בלבד: **Add or set field** (Replace or create / Replace existing only; שורות text בלבד; שורת file עם אותו key -> Unchanged), **Remove field**. mode אחר -> Unchanged "body is not form-data / urlencoded". אין Reset של body.
- אזהרה לא חוסמת: raw JSON שהופך ללא תקין -> "invalid JSON after replace".

### Pre-request Script / Tests
- Find and replace: על הקוד כמחרוזת.
- Bulk edit (D-11):
  - **Clear script**.
  - **Add snippet**: עורך קוד קטן + שלושה כפתורים: `At the start` / `At the end` (ברירת מחדל) / `Replace the script` (U-5). At the start/end מוסיפים שורה ריקה בין הסניפט לקוד הקיים; על script ריק שלושתם זהים.

### All (Find and replace בלבד)
- טקסט על כל היעדים למעלה, בבקשות בלבד.

## 8. משתנים וסודות

- החיפוש על הטקסט השמור; `{{var}}` נמצא כטקסט.
- אזהרה לא חוסמת: Replace / Add or set / Add snippet שמכניס `{{name}}` שלא מוגדר באף scope.
- שדות סודיים (`AUTH_SECRET_FIELDS`, `server/src/utils/fieldSecrets.ts:12`): נכללים בחיפוש; ב-preview ממוסכים (`••••••`) עם תווית "secret value", בלי הקשר; ערך `{{var}}` (לפי `isVar`) מוצג רגיל. השרת לא מחזיר את הערך ב-preview.
- Audit בלי ערכים.

## 9. בטיחות

- **הרשאות:** preview ו-apply ב-`checkPermission('collection', 'editor')`; viewer (כולל editor שהורד ב-collection roles) מקבל 403 ולא רואה נקודות כניסה (D-12).
- **אין undo (D-1)**, ולכן **חלון אישור** (`ConfirmModal`) לפני Replace All, Replace in this request וכל Apply ב-Bulk edit:
  - סיכום: "Replace 143 matches in 37 requests" / "Reset headers in 37 requests".
  - פירוט לפי שדה: "URL: 37 · Headers: 12 · Auth: 4".
  - פעולות הרסניות בשורות מודגשות: "Deletes 58 headers", "Clears the script of 6 requests", "Replaces the whole script in 20 requests", "Removes auth from 9 requests".
  - אזהרות פעילות: unsaved tabs, fork, בקשות WSDL, `{{var}}` לא מוגדר, invalid JSON.
  - **"This cannot be undone."**
  - Cancel (focus ברירת מחדל) ו-"Replace" / "Apply"; אדום כשהפעולה הרסנית (Reset, Remove, Clear, Replace the script, Set auth = None).
  - Replace בודד של match אחד: בלי חלון.
- **Atomicity:** apply בטרנזקציה אחת; הכול או כלום.
- **Concurrency:** preview מחזיר `previewId` ו-`version` לכל בקשה. ב-apply השרת קורא מחדש בטרנזקציה; בקשה שהשתנתה (לא ע"י אותו user+session) או נמחקה -> 409 `REQUESTS_CHANGED` "Some requests changed since you searched. Search again." כל עדכון עם `baseVersion`.
- **Tabs פתוחים (D-2):** הלקוח שולח ב-preview את ה-ids של בקשות פתוחות עם שינויים לא שמורים; preview וחלון האישור מסמנים "unsaved changes in your tab". ב-apply ה-emit מסומן `_bulkReplace: { by, byUserId }`, וה-tab מקבל banner (בסגנון `useRefreshBanner`) "Find and replace changed this request. Load new version / Keep my edits", **גם אצל אותו משתמש**. tabs נקיים מתעדכנים בשקט.
- **Realtime:** `request:updated` לכל בקשה; toast לחברי צוות: "Dana replaced 143 matches in Orders API".
- **Audit:** פעולה אחת `collection.findReplace`: collectionId, folderId, tab, target, op kind, counts, שמות שדות. בלי find/replace/snippet.
- **Forks (D-13):** מותר; ב-fork אזהרה ב-preview ובחלון האישור: "Changed requests stop receiving updates from the source collection". אחרי apply: `syncForksAsync(collectionId)` פעם אחת.
- **WSDL:** info "These requests will count as edited in the next Refresh WSDL".

## 10. Edge cases

- Scope בלי בקשות -> "No requests in this folder".
- 0 matches -> "No results" + "Search is on saved request values; {{variables}} are not resolved, and folder and collection settings are not searched".
- Regex באורך אפס (`^`, `a*`): לא נספר ולא מוחלף; אם זה כל מה שנמצא: "This pattern matches empty text".
- Replace שמכיל את ה-Find (`a` -> `aa`): החלפה אחת לכל match מקורי.
- רווחים/שורות חדשות ב-Find מותרים; Regex `\n`.
- Headers עם אותו שם ברישיות שונות: Add or set מעדכן את כולן.
- Query key ריק / שורות כפולות: נשמרות.
- URL בלי `?` עם params שמורים: Add or set / Remove query בונה URL עם `?`.
- form-data file rows: לא נוגעים.
- בקשה שנמחקה בין preview ל-apply -> 409.
- Electron / offline: אותו API.
- Shared links משקפים את ההחלפה (collection חי).

## 11. מגבלות

- Find עד 1,000 תווים, Replace עד 10,000, snippet עד 100,000.
- עד 5,000 בקשות ב-scope, עד 20,000 matches ב-apply; מעבר לזה 413 "Narrow the search to a folder".
- Regex בשרת עם הגנת ReDoS (למשל `vm` עם `timeout: 2000`) -> 400 "Pattern took too long".
- Preview בזיכרון 10 דקות, עד 20 לכל השרת; פג -> 409 `PREVIEW_EXPIRED`.
- Rate limit על preview (debounce בלקוח + `rateLimit` בשרת).

## 12. API בשרת

Routes ב-`server/src/routes/collections.ts`, schema ב-`server/src/schemas/collections.schemas.ts`, לוגיקה טהורה ב-`server/src/utils/findReplace.ts` (קובץ קוד חדש).

```
POST /api/collections/:id/find-replace/preview      checkPermission('collection', 'editor')
body: {
  folderId?: string | null,                // scope: הבקשות בתיקייה ובצאצאיה, או בכל ה-collection
  target: 'url'|'query'|'headers'|'auth'|'body'|'preRequestScript'|'testScript'|'all',
  op:
    | { kind: 'text', find: string, replace: string, matchCase: boolean, wholeWord: boolean, regex: boolean }
    | { kind: 'addOrSet', key: string, value: string, mode: 'orCreate'|'existingOnly' }   // query, headers, body form
    | { kind: 'removeKey', key: string }                                                 // query, headers, body form
    | { kind: 'reset', removeSoapHeaders?: boolean }                                     // query, headers
    | { kind: 'setAuth', auth: RequestAuth, onlyIfType?: string[] }
    | { kind: 'clearScript' }
    | { kind: 'addSnippet', code: string, position: 'start'|'end'|'replace' },
  dirtyRequestIds?: string[]
}
-> 200 { previewId, expiresAt, totals: { matches, requests, unchanged },
     destructive: { headersDeleted, paramsDeleted, scriptsCleared, scriptsReplaced, authRemoved },
     items: [ { id, name, path, method, version,
       matches: [{ matchId, field, rowIndex?, disabled?: true, before, after, secret?: true }],
       unchangedReason?, warnings?: ['unsavedTab'|'invalidJson'|'undefinedVariable'|'soapEdited'] } ],
     fork: boolean, truncated: boolean }

POST /api/collections/:id/find-replace/apply       checkPermission('collection', 'editor')
body: { previewId, include?: { [requestId]: 'all' | string[] /* matchIds */ }, exclude?: string[] }
-> 200 { changed: { requests, matches } }
-> 409 { code: 'REQUESTS_CHANGED' | 'PREVIEW_EXPIRED' }
```

- `folderId` חייב להיות בתוך ה-collection (אחרת 400).
- Replace בודד / Replace in this request = apply עם `include` מצומצם; אחרי apply חלקי הלקוח מבקש preview חדש.
- apply כותב **רק** דרך `RequestRepository.update(..., { transaction, origin, baseVersion })`; אף פעם לא `FolderRepository` / `CollectionRepository` לכתיבה. emit אחרי commit; audit; `syncForksAsync`.
- ה-preview לעולם לא מחזיר ערך סודי.

## 13. Out of scope (v1)

- Undo מכל סוג (D-1).
- auth ו-scripts של תיקיות ושל ה-collection (D-3).
- environments, globals, collection variables, שמות, descriptions, comments, saved responses, history (D-14).
- JSONPath / XPath; Set auth מסוג OAuth 2.0 / NTLM; Reset של body.
- Find על כמה collections יחד; קיצור מקלדת חדש; Preserve case.

## 14. Acceptance criteria

1. Editor רואה "Find and replace…" ו-"Bulk edit…" בתפריט של collection ושל folder; כל אחד פותח את אותו דיאלוג על ה-tab שלו. viewer לא רואה אותם, לא את הקישורים בעורך ולא את פריט ה-Ctrl+K; ה-API מחזיר לו 403.
2. בכל sub-tab רלוונטי של עורך בקשה שמורה מופיע "Bulk edit <target> in <folder>…", שפותח את Bulk edit עם היעד וה-scope הנכונים.
3. Ctrl+K עם שם collection מציע "Find and replace in <collection>…", שפותח את tab Find and replace.
4. Text על URL: `api.old.com` -> `api.new.com` מציג "N matches in M requests" לפני שינוי; Replace All (אחרי אישור) משנה את כולן; אחרי reload הערכים חדשים; params מסונכרנים ושורות disabled נשמרות.
5. Replace בודד משנה match אחד בלי חלון אישור; Dismiss מוציא match מ-Replace All.
6. Match case / Whole word / Regex (כולל `$1`) עובדים; regex לא תקין = שגיאה ו-0 matches.
7. Query Add or set: ברירת המחדל Replace or create מוסיפה לבקשות בלי ה-key (enabled); Replace existing only משנה רק בקשות שיש להן אותו; key מכובה מתעדכן ונשאר מכובה; ה-URL משקף רק שורות enabled.
8. Query Reset all מנקה params ואת ה-query מה-URL.
9. Headers Reset all מוחק את כל השורות השמורות; בקשה עם Basic auth עדיין שולחת `Authorization`; בקשת SOAP שומרת `Content-Type`/`SOAPAction`, ומאבדת אותם רק עם ה-checkbox; פעולת headers חלה גם על בקשת WS.
10. Set auth = Basic עם `{{user}}`/`{{pass}}` משנה את כל הבקשות ב-scope; ה-auth של התיקיות ושל ה-collection לא משתנה; Inherit מציג מאיפה כל בקשה תירש.
11. Scope של folder כולל בקשות בתתי-תיקיות ולא בקשות אחיות.
12. Scripts: Clear, ו-Add snippet עם ברירת מחדל At the end, At the start ו-Replace the script, עובדים על בקשות; ה-scripts של תיקיות ושל ה-collection לא משתנים.
13. Body: Add or set / Remove field ב-form-data ו-urlencoded; בקשות raw ב-Unchanged.
14. ערך סודי ממוסך ב-preview ולא נמצא בתשובת ה-preview.
15. חלון האישור מציג ספירות, פעולות הרסניות ו-"This cannot be undone"; Cancel לא משנה כלום.
16. Escape בטופס ממולא שואל "Discard your changes?" ולא סוגר בשקט; בטופס ריק סוגר מיד.
17. בקשה שנשמרה ע"י משתמש אחר בין preview ל-apply -> 409, ושום בקשה לא השתנתה.
18. משתמש B עם tab נקי רואה את הערך החדש בלי reload; tab מלוכלך (גם של אותו משתמש A) מקבל banner ולא נדרס בשקט.
19. ב-fork מופיעה אזהרה, וההחלפה מותרת.
20. אין שורות חדשות ב-`fperrors`.

## 15. בדיקות

הקובץ החדש היחיד: `server/src/tests/findReplace.test.ts` (D-15). כל השאר בקבצים קיימים.

| מה | קובץ |
|---|---|
| מנוע (טהור): text/regex/whole word/case, zero-length, סנכרון URL-params ו-disabled, pathVariables, Add or set / Remove / Reset ב-headers/query/form, SOAP headers, headers ב-connection (WS כן, Kafka לא), Set auth + filter, Clear / Add snippet (3 מיקומים), מיסוך סודות, `{{var}}` לא מוגדר, invalid JSON | `server/src/tests/findReplace.test.ts` (חדש, מאושר) |
| UI: שני פריטי התפריט (collection + folder), URL text, Replace בודד, Dismiss, חלון אישור, Escape עם טופס ממולא, Query add-or-set/reset, Headers reset, Set auth, folder scope, Add snippet | `tests/e2e/collections-tree/tree-ops.spec.ts` (`test.describe('Find and replace', ...)`, ליד בדיקות התפריט) |
| קישור "Bulk edit … in …" ב-sub-tabs; שליחה אחרי Reset headers עדיין שולחת Authorization; URL/params מסונכרנים בעורך | `tests/e2e/requests/request-url-headers-body.spec.ts` |
| פריט "Find and replace in <collection>…" ב-Ctrl+K | הקובץ הקיים של global search בעולם W6 (`tests/e2e/history-search/`; לבחור את ה-spec של global search שם) |
| שני משתמשים: tab נקי מתעדכן, tab מלוכלך מקבל banner, toast לחבר צוות | `tests/e2e/realtime/realtime-sync.spec.ts` (ליד "a teammate refreshes the WSDL") |
| viewer לא רואה תפריט/קישור/Ctrl+K; API = 403 | `tests/e2e/workspaces-rbac-share/roles-permissions.spec.ts` (`tree menu for a viewer`, `API`) |
| 403 ל-collection role viewer, audit בלי ערכים | `server/src/tests/collection-rbac.test.ts` (ליד `audit log of collection changes`) |
| 409 על drift, PREVIEW_EXPIRED, atomicity, סודות לא בתשובה, מגבלות, ReDoS, folder/collection לא משתנים | `server/src/tests/regressions.e2e.test.ts` |
| SOAP headers נשמרים ב-reset בבקשה מ-WSDL | `tests/e2e/import-export/import-file.spec.ts` |

הרצה: רק ה-specs שנגעו, לא ה-suite המלא בלי אישור. Docs: פיצ'ר נראה למשתמש, לכן עדכון `reqspaceDocs` (`src/content/docs/en/*.md`) ו-`README.md` באותה משימה.

## 16. סדר מימוש

1. **שרת, מנוע:** `server/src/utils/findReplace.ts` (טהור: matching, ops לכל יעד, סנכרון URL/params/pathVariables, מיסוך) + `server/src/tests/findReplace.test.ts`.
2. **שרת, API:** zod schemas, `preview` / `apply` ב-`routes/collections.ts` (הרשאה, scope רקורסיבי, preview cache, טרנזקציה + `baseVersion`, 409, emit עם `_bulkReplace`, audit, `syncForksAsync`, מגבלות ו-ReDoS) + בדיקות ב-`collection-rbac.test.ts` וב-`regressions.e2e.test.ts`.
3. **לקוח, דיאלוג:** שני tabs, preview, Replace / Replace All / Dismiss, Bulk edit forms, חלון אישור, Escape (U-6).
4. **לקוח, נקודות כניסה:** שני פריטי תפריט בעץ, קישורי "Bulk edit … in …" ב-`RequestEditor.tsx`, פריט ב-`GlobalSearchModal.tsx`, הסתרה ל-viewer.
5. **לקוח, realtime:** טיפול ב-`_bulkReplace` ב-`SocketSync.tsx` (banner גם לאותו משתמש), toast לחברי צוות.
6. **e2e** בקבצים שבסעיף 15, הרצת ה-specs שנגעו בלבד, ואז docs (`reqspaceDocs`, `README.md`).

## 17. שאלות פתוחות

אין.
