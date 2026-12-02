# plan.md

הנחת היסוד (הכפתור מייצא workspace אחד והניסוח מטעה): holds. ראיות ב-design.md.

## משימות

### 1. תיקון הכותרת, הפסקה והכפתור
סוג: קוד
- מטרה: ניסוח מדויק של היקף הייצוא.
- קובץ: `client/src/pages/AdminPage.tsx:838-854`.
- שינוי:
  - כותרת: "Export / Import Active Workspace".
  - פסקה: הפעולה חלה על ה-workspace הפעיל (`useAuthStore` `activeWorkspace.name`). נכללים collections, folders, requests ו-environments. לא נכללים הגדרות מערכת, globals וערכי סודות (הסודות מרוקנים). לייצוא כל ה-workspaces יש להשתמש ב-"Full System Backup" למעלה.
  - כפתור: `Export Data` ואחריו שם ה-workspace כשהוא קיים.
  - אין לשנות `data-testid`, `onClick` או ה-endpoint.
- בדיקה: `tsc` של הלקוח עובר, והטקסט אינו מכיל "full dump", "system data" או "system configuration" (Grep).

### 2. הסרת globals מחלון אישור הייבוא
סוג: קוד
- תלות: משימה 1, אותו קובץ.
- מטרה: החלון מציין רק מה שנכנס בפועל.
- קובץ: `AdminPage.tsx:870`.
- שינוי: `This will insert all dumped collections, folders, requests, and environments into the current workspace. Proceed?`. ללא שינוי ב-`:878` וב-`:879`.
- בדיקה: `tests/e2e/admin/admin-data-import-export.spec.ts` עובר. הוא בודק את `This will insert all dumped` ו-`already has`.

### 3. אימות ידני
סוג: בדיקת אדם
- מטרה: לאשר שהמדווח לחץ על "Export Data" ולא על "Full System Backup".
- בדיקה: האדם פותח את עמוד האדמין, בודק את הטקסט החדש, ומוודא שייצוא מ-"Full System Backup" כולל את כל ה-workspaces. אם חסרים שם, נפתחת חקירה נפרדת של `buildDump` ו-TABLES ב-`systemTransfer.ts`.

## טבלת פרטי הדיווח

| פרט | מצב |
|---|---|
| "Export Data" לא כולל את כל ה-workspaces | מוסבר: `AdminPage.tsx:847-849`, `admin.ts:453-477` |
| הטקסט הבטיח הגדרות מערכת ו-globals | משימה 1 פותרת (הניסוח מתוקן) |
| חלון אישור הייבוא מזכיר globals | משימה 2 פותרת |
| המדווח לחץ על "Export Data" ולא על "Full System Backup" | פתוח, משימה 3 |
| Full System Backup חסר workspaces | פתוח. qa-1 ראה counts.workspaces=2 בהרצה ידנית, ואין טסט אוטומטי |
| מה `App.tsx:156` מחזיר לאדמין | לא נבדק |
