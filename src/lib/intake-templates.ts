import type { ClientField, QuestionType } from "@/lib/intake";

/**
 * Questionnaires a firm can start from.
 *
 * Every one of these is a starting point and nothing more: the builder can
 * reword, reorder and remove anything here. They exist so the first link goes
 * out in a minute instead of an afternoon.
 */

export type TemplateQuestion = {
  type: QuestionType;
  label: string;
  help?: string;
  body?: string;
  required: boolean;
  options?: string[];
  /** 1-based index into the same list — the position the parent will be given. */
  dependsOn?: number;
  dependsValue?: string;
  /** The detail about the client this answer is. */
  fills?: ClientField;
};

export type Template = {
  key: string;
  name: string;
  intro: string;
  note: string;
  questions: TemplateQuestion[];
};

/**
 * Selling an apartment, as a conveyancing practice actually asks it.
 *
 * Taken from the questionnaire a working firm was already sending, not
 * invented: the gap between "attach relevant documents" and "the mortgage
 * balance report, which your bank's app will give you" is the gap between a
 * client who complies and one who asks what you meant. Every line that says
 * where a document comes from is doing real work.
 *
 * The fee is left blank on purpose. A rate is the firm's own business term,
 * and shipping somebody else's would quietly set a price they never agreed to.
 */
const APARTMENT_SALE: Template = {
  key: "apartment-sale",
  name: "שאלון ללקוח שמוכר דירה",
  intro: "כמה פרטים ומסמכים כדי שנוכל להתחיל לטפל במכירה. אפשר למלא מהטלפון.",
  note: "מכירת דירה: מסמכים, גילוי נאות, ייפוי כוח וחתימה.",
  questions: [
    { type: "text", label: "מספר תעודת זהות", help: "כולל ספרת הביקורת. מי שאין לו תעודת זהות ישראלית יכול למלא מספר דרכון.", required: true, fills: "national_id" },
    { type: "yes_no", label: "האם הדירה רשומה על שמך?", required: true },
    { type: "file", label: "צרף צילום תעודת זהות מקדימה ומאחורה כולל ספח", required: true },
    { type: "file", label: "במידה ורכשת את הדירה שלך מקבלן צרף לי את הסכם הרכישה שלך מולו", required: false },
    { type: "file", label: "צרף אישור מס רכישה", help: "מוציאים מהאזור האישי ברשות המיסים", required: true },
    { type: "file", label: "שובר ארנונה", required: true },
    { type: "file", label: "צרף דוח יתרות משכנתא", help: "ניתן להוציא מהאפליקציה של הבנק", required: false },
    { type: "file", label: "נסח טאבו ודוחות עיון", help: "כרוך בעמלה למדינה בסך כ‑40 ₪", required: true },
    { type: "single_choice", label: "האם הדירה מושכרת או שאתם גרים בדירה?", required: true, options: ["מושכרת", "אנחנו גרים בדירה", "הדירה ריקה"] },
    { type: "file", label: "נא לצרף חוזה שכירות", required: true, dependsOn: 9, dependsValue: "מושכרת" },
    { type: "yes_no", label: "האם היו תקלות ו/או ליקויים בדירה?", required: true },
    { type: "long_text", label: "פרט אילו תקלות או ליקויים היו, ומה תוקן", required: true, dependsOn: 11, dependsValue: "yes" },
    { type: "yes_no", label: "האם יש כיום תקלות ו/או ליקויים ו/או רטיבויות ו/או בעיות איטום בדירה?", required: true },
    { type: "long_text", label: "פרט מה קיים כיום", help: "חשוב לגילוי נאות מול הקונה", required: false, dependsOn: 13, dependsValue: "yes" },
    { type: "file", label: "צרף אסמכתא", required: true, dependsOn: 13, dependsValue: "yes" },
    { type: "yes_no", label: "האם זו הדירה היחידה שבבעלותכם?", required: true },
    { type: "file", label: "צרף נסח טאבו/ אישור זכויות/חוזה רכישה", required: true, dependsOn: 16, dependsValue: "no" },
    { type: "yes_no", label: "האם הינכם בעלי זכויות בדירה נוספת (לרבות חלק מדירה) שקיבלתם במתנה או בירושה?", required: true },
    { type: "file", label: "צרף נסח טאבו / אישור זכויות/ חוזה רכישה", required: true, dependsOn: 18, dependsValue: "yes" },
    { type: "yes_no", label: "האם ביצעתם תוספת בנייה בדירה או שינוי פנימי (לדוגמה שבירת קירות)?", required: true },
    { type: "long_text", label: "פרט מה בוצע, ומתי", help: "אם יש היתר — אפשר לצרף אותו בשאלה הבאה", required: false, dependsOn: 20, dependsValue: "yes" },
    { type: "file", label: "צרף אישור ניהול חשבון", help: "עדיף משותף ככל ומדובר בזוג נשוי", required: true },
    { type: "text", label: "מה פריסת התשלומים עליה סוכם עם הקונה, ככל וסוכם?", required: false },
    { type: "text", label: "מה תאריך מסירת החזקה (פינוי הדירה), ככל וסוכם עם הקונה?", required: false },
    { type: "consent", label: "ייפוי כוח להוצאת אישורי מסים והזמנת מסמכים", body:
        "אני החתום/ה מטה מייפה בזאת את כוחו של עורך הדין לפעול בשמי ובמקומי לצורך הטיפול במכירת הדירה מושא שאלון זה, ובכלל זה:\n"
          +         "\n"
          +         "1. להוציא ולקבל אישורי מסים, לרבות אישור מס שבח, מס רכישה והיטל השבחה.\n"
          +         "2. להזמין ולקבל מסמכים הרלוונטיים לדירה מכל רשות או גוף, לרבות נסח טאבו, דוחות עיון, אישורי עירייה, ארנונה ומים.\n"
          +         "3. לפנות לרשויות המס, לרשות מקרקעי ישראל, לעירייה ולוועדה המקומית לתכנון ובנייה בכל עניין הנוגע לדירה.\n"
          +         "\n"
          +         "ידוע לי כי ייפוי כוח זה ניתן לצורך הטיפול האמור בלבד, וכי אוכל לבטלו בהודעה בכתב.\n", required: true },
    { type: "consent", label: "שכר טרחה ולוח תשלומים",
      body:
        "שכר טרחה: ___% משווי העסקה, בתוספת מע״מ כדין.\n"
          + "\n"
          + "לוח התשלומים:\n"
          + "___% + מע״מ במעמד אישור מסמך זה.\n"
          + "___% + מע״מ במעמד החתימה על הסכם המכר\n"
          + "\n"
          + "⚠️ למילוי על ידי המשרד לפני שליחת השאלון ללקוח.",
      required: true },
    { type: "consent", label: "אישור והצהרה", body:"אני מאשר/ת שהפרטים שמסרתי נכונים ומלאים, ומסכים/ה לשימוש בהם לצורך הטיפול בפנייתי.", required: true },
    { type: "text", label: "גוש", help: "מופיע בראש נסח הטאבו שצירפת", required: false },
    { type: "text", label: "חלקה", help: "מופיע בראש נסח הטאבו שצירפת", required: false },
    { type: "text", label: "רחוב", help: "הרחוב ומספר הבית של הדירה שנמכרת", required: true },
    { type: "text", label: "עיר", help: "העיר שבה נמצאת הדירה", required: true },
    { type: "consent", label: "יפוי כח בלתי חוזר", help: "הפרטים שלך ופרטי הנכס נכנסים לנוסח לבד", body:
        "יפוי כח בלתי חוזר\n"
          +         "נוטריוני/לפי סעיף 91 לחוק לשכת עורכי הדין תשכ\"א - 1961\n"
          +         "\n"
          +         "אני הח\"מ, [שם הלקוחות ומספר זהות] ממנה ומייפה בזה את כוחו של עוה\"ד [שם העו\"ד] להיות לב\"כ חוקי והמורשה מטעמי, לעשות בשמי, עבורי ובמקומי את כל הפעולות הבאות להלן, וכל אחת מהן בנפרד, בקשר למקרקעין ברחוב [רחוב] בעיר [עיר] הידועים גם כחלקה [חלקה] בגוש [גוש] (להלן - \"הנכס\"):\n"
          +         "\n"
          +         " * להופיע בשמי ובמקומי בפני כל רשות ו/או גוף ו/או מוסד ממשלתי ו/או עירוני ו/או ציבורי ו/או אחר כלשהו ומבלי לגרוע מכלליות האמור לעיל בפני רשות מקרקעי ישראל ו/או מיסוי מקרקעין ו/או הממונה על הרכוש הממשלתי והנטוש באיו\"ש ו/או רשם המקרקעין ו/או מפקח על רישום מקרקעין ו/או כל נושא תפקיד אחר במשרדים ו/או בלשכות של רישום המקרקעין ו/או הסדר קרקעות ו/או מחלקת המדידות ו/או ועדות בנין ערים למיניהן ו/או משרדי מס שבח מקרקעין ו/או משרדי מס רכוש ו/או משרדי כל חברה משכנת ולעשות ו/או לפעול ו/או לחתום בשמנו ובמקומנו על הצהרות, תעודות, בקשות, התחייבויות, חוזים, הסכמים, תביעות, ויתורים, קבלות, תכניות, מפות, עסקות, שטרות עסקה ו/או העברה מכל מין וסוג לרבות ומבלי לגרוע מכלליות האמור לעיל שטרות עסקה ו/או העברה ו/או רישום של מכר ו/או חכירה ו/או העברת שכירות ו/או חכירת משנה ו/או כל זכות אחרת, שטרי משכנתא ו/או שעבוד ו/או התחייבויות לרישום משכנתא ו/או זיקת הנאה למיניהן ו/או רישום הערות אזהרה ו/או מחיקת הערות אזהרה וכל תיקון ו/או שינוי ו/או ביטול של כל אחד מן המסמכים ו/או הפעולות הנ\"ל, ובדרך כלל לעשות כל פעולה הן בתמורה והן ללא תמורה ולחתום על כל מסמך הדרוש לביצוע הפעולות והמעשים המפורטים ביפוי כוח זה ו/או הכרוך בהן והכל כפי שבאיי כוחנו הנ\"ל ימצאו לנכון ולמועיל.\n"
          +         "\n"
          +         " * לשלם בשמנו ובמקומנו ועל חשבוננו את כל התשלומים, המיסים, האגרות, הארנונות והיטלים ו/או תשלומי חובה למיניהם וכל הוצאה מכל מין וסוג שהוא החלים עלינו ו/או על הנכס ושיידרשו לצורך השגת כל אישור ו/או תעודה ו/או מסמך שיידרש לצורך ביצוע ו/או רישום כל הפעולות הנזכרות ביפוי כוח זה ו/או שיידרשו אם במישרין ואם בעקיפין, לשם העברת רישום הזכויות בנכס משמנו לשם הקונים.\n"
          +         "\n"
          +         " * להתחייב, להצהיר ולחתום בכל עת ובכל מקום ולפעל ככל הנחוץ, המועיל והנדרש לשם ביצוע העברת רישום הזכויות בנכס משמנו לשם הקונים.\n"
          +         "\n"
          +         " * יפוי כוח זה יפורש באופן המרחיב ביותר כדי שבאיי כוחנו הנ\"ל יוכלו לעשות בשמנו ובמקומנו את כל אשר אנו רשאים לעשות בעצמנו ו/או באמצעות אחרים לשם העברת רישום הזכויות בנכס משמנו לשם הקונים.\n"
          +         "\n"
          +         " * באיי כוחנו הנ\"ל רשאים להעביר לאחר/ים את ביצוע מקצת או את כל הפעולות הנזכרות ביפוי כוח זה ולאצול לאחר/ים כל סמכות מהסמכויות המוקנות בו ולבטל כל העברה ו/או אצילה שנעשו כנ\"ל, ולהעבירן ו/או לאצלן מחדש.\n"
          +         "\n"
          +         " * כל מעשה שיעשו באיי כוחנו הנ\"ל או כל מה שייגרם על-ידם בכל הנוגע לפעולות לפי יפוי כוח זה, יחייב אותנו, את יורשינו, את חליפינו ואת כל הבאים מכוחנו והרינו מסכימים מראש לכל מעשיהם של באיי כוחנו הנ\"ל שייעשו בתוקף יפוי כוח זה.\n"
          +         "\n"
          +         " * ביפוי כוח זה לשון יחיד גם לשון רבים במשמע ולהיפך, ולשון זכר גם לשון נקבה במשמע ולהיפך, הכל לפי המקרה.\n"
          +         "\n"
          +         " * היות וזכויות צד ג' תלויות ביפוי כח זה, הוא יהיה בלתי חוזר, לא תהיה לי/לנו רשות לבטלו או לשנותו וכוחו יהיה יפה גם אחרי פטירתי/נו, והוא יחייב גם את יורשיי/נו, אפוטרופסיי/נו, ומנהלי עזבוני/נו.\n"
          +         "\n"
          +         " * אנו מסכימים בזה במפורש כי באי כוחנו הנ\"ל יחתמו על כל מסמך בשמנו ובשם הצד השני לעסקה.\n"
          +         "\n"
          +         "ולראיה באנו על החתום ביום [dd/mm/yyyy]\n"
          +         "[שם הלקוחות]\n", required: false },
    { type: "signature", label: "חתימה", required: true },
  ],
};

/**
 * The general one: enough to open a file in any field.
 */
const FIRST_MEETING: Template = {
  key: "first-meeting",
  name: "שאלון פתיחת תיק",
  intro: "כמה פרטים ומסמכים לפני הפגישה הראשונה. אפשר למלא מהטלפון.",
  note: "שאלון כללי לפתיחת תיק בכל תחום.",
  questions: [
    { type: "text", label: "שם מלא כפי שמופיע בתעודת הזהות", required: true, fills: "name" },
    { type: "text", label: "מספר תעודת זהות", required: true, fills: "national_id" },
    { type: "text", label: "כתובת מלאה", required: true },
    { type: "text", label: "טלפון", required: true, fills: "phone" },
    { type: "text", label: "אימייל", required: false, fills: "email" },
    { type: "file", label: "צילום תעודת זהות", required: true },
    { type: "long_text", label: "ספר בקצרה במה מדובר", required: true },
    { type: "file", label: "מסמכים רלוונטיים — חוזים, מכתבים, כל דבר שקיבלת", required: false },
  ],
};

/**
 * Order matters. A new firm is seeded from this list, and the first entry
 * becomes the one the client card offers first, so the general questionnaire
 * leads and the specialised one follows.
 */
export const TEMPLATES: Template[] = [FIRST_MEETING, APARTMENT_SALE];
