# plan

## טבלת פרטי הדיווח

| פרט | מצב | ראיה |
|---|---|---|
| "export system data לא ייצא את כל ה-workspaces" | השינוי מסביר ומונע בלבול: הכפתור מייצא workspace אחד | AdminPage.tsx:847-849, admin.ts:453-460 |
| הכותרת/הפסקה מבטיחות system configuration | השינוי פותר: הטענה שגויה | admin.ts:477 (אין config) |
| הפסקה מזכירה globals | השינוי פותר: globals לא בקובץ | workspaces.ts:196, admin.ts:477 |
| "רק לאלו שהייתי חבר בהם" | פתוח: אין קוד כזה בגרסה נוכחית; תלוי בגרסה שרצה אצלו (לפני 1.6.5, ddd2924) | מהישיבה |
| "עשיתי כאדמין" | מוסבר (requireSuperAdmin), לא משתנה | admin.ts:25 |
| "במחשב אחר" | פתוח, לא נבדק | – |
| "Check file" מושבת | פתוח, לא שוחזר | SystemBackupPanel.tsx:104,121 |

## משימות

### 1. תיקון הטקסט ב-AdminPage
סוג: קוד
- מטרה: כותרת, פסקה וחלון אישור הייבוא יתארו workspace אחד, בלי system configuration ובלי globals, עם הפניה ל-"Full System Backup".
- קובץ: `client/src/pages/AdminPage.tsx`
  - שורה 838: `title="Export / Import Current Workspace"`
  - שורות 839-842: `Exports the active workspace only (its collections, folders, requests and environments) as a JSON file. Values of secret variables are left blank. Import loads such a file into the active workspace, in this or another Reqspace instance. To export the whole system, including all workspaces, use "Full System Backup" above.`
  - שורה 870: `This will insert all dumped collections and environments into the current workspace. Proceed?`
- לא לגעת בלוגיקה, ב-testid, ב-SystemBackupPanel או ב-admin.ts.
- בדיקה: grep ב-`client/src` ל-`system configuration` ול-`globals` באזור הזה: אין התאמות; `tests/e2e/admin/admin-data-import-export.spec.ts` (משתמש ב-testid בלבד, שורות 59-61) ממשיך לעבור.

### 2. בדיקת עין
סוג: בדיקת אדם
- מטרה: לוודא שהטקסט נראה תקין במסך Admin, מתחת ל-"Full System Backup".
- בדיקה: פתיחת מסך Admin וקריאת האזור.

### 3. בירור הפרטים הפתוחים
סוג: בדיקת אדם
- מטרה: לברר באיזה כפתור ובאיזו גרסה האדם השתמש במחשב האחר, ולנסות את "Check file" ידנית עם קובץ וסיסמה של 8 תווים.
- בדיקה: תשובה מהאדם.
