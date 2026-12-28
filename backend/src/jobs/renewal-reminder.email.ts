import { esc } from "./weekly-digest.email.ts";

// Prices must match PLAN_AMOUNTS_IQD in subscriptions.service.ts. Only the 1-month
// figure is quoted — the renewal charge is always one interval, and the vast
// majority of subscriptions are monthly. Shown as "about" so a 3/6/12-month
// subscriber is never told a precise figure that is wrong for their interval.
const MONTHLY_IQD: Record<string, number> = { GOLD: 25_000, PREMIUM: 45_000 };

const PLAN_KU: Record<string, string> = { GOLD: "زێڕین", PREMIUM: "پریمیۆم" };

// Written out because Node/Bun builds don't all ship Central Kurdish (ckb) dates.
const MONTHS_KU = [
  "کانوونی دووەم", "شوبات", "ئازار", "نیسان", "ئایار", "حوزەیران",
  "تەممووز", "ئاب", "ئەیلوول", "تشرینی یەکەم", "تشرینی دووەم", "کانوونی یەکەم",
];

const kuDigits = (value: number | string) => String(value).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]!);

export function renewalReminderSubject(plan: string, days: number): string {
  return `Your Tutelage ${plan} plan renews in ${days} days | پلانی ${PLAN_KU[plan] ?? plan}ت دوای ${kuDigits(days)} ڕۆژی تر نوێ دەبێتەوە`;
}

export interface RenewalReminderInput {
  displayName: string;
  plan: string;
  renewsOn: Date;
  billingUrl: string;
}

export function buildRenewalReminderHtml(input: RenewalReminderInput): string {
  const { displayName, plan, renewsOn, billingUrl } = input;

  const date = renewsOn.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const amount = MONTHLY_IQD[plan];
  const amountLine = amount
    ? `about <strong>${amount.toLocaleString("en-US")} IQD</strong>`
    : "your plan's usual amount";

  const planKu = esc(PLAN_KU[plan] ?? plan);
  const dateKu = `${kuDigits(renewsOn.getUTCDate())}ی ${MONTHS_KU[renewsOn.getUTCMonth()]}ی ${kuDigits(renewsOn.getUTCFullYear())}`;
  const amountKu = amount
    ? `نزیکەی <strong>${kuDigits(amount.toLocaleString("en-US").replace(",", "٬"))} دینار</strong>`
    : "بڕی ئاسایی پلانەکەت";

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1e21;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6e8eb;border-radius:16px;overflow:hidden;">
      <div style="padding:24px 28px 8px;">
        <p style="margin:0 0 4px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#8a8f98;">Tutelage</p>
        <h1 style="margin:0;font-size:22px;line-height:1.3;">Your ${esc(plan)} plan renews in 3 days</h1>
      </div>

      <div style="padding:8px 28px 4px;font-size:15px;line-height:1.6;color:#3c4149;">
        <p style="margin:0 0 16px;">Hi ${esc(displayName)},</p>
        <p style="margin:0 0 16px;">
          This is a heads-up that your <strong>${esc(plan)}</strong> subscription renews automatically on
          <strong>${esc(date)}</strong>, and FIB will charge you ${amountLine} for the next period.
        </p>
        <p style="margin:0 0 16px;">
          You don't need to do anything if you want to keep learning. This email is just so the
          charge is never a surprise.
        </p>
        <p style="margin:0 0 20px;">
          If you'd rather not renew, you can turn renewal off any time before that date. You'll
          keep full ${esc(plan)} access until ${esc(date)}, and then move to the free plan.
        </p>
      </div>

      <div dir="rtl" lang="ckb" style="margin:0 28px;padding:20px 0 4px;border-top:1px solid #eef0f2;text-align:right;font-family:Vazirmatn,'Segoe UI',Tahoma,Arial,sans-serif;font-size:15px;line-height:1.9;color:#3c4149;">
        <h2 style="margin:0 0 12px;font-size:20px;line-height:1.5;color:#1c1e21;">پلانی ${planKu}ت دوای ٣ ڕۆژی تر نوێ دەبێتەوە</h2>
        <p style="margin:0 0 16px;">سڵاو <bdi>${esc(displayName)}</bdi>،</p>
        <p style="margin:0 0 16px;">
          بەشداریکردنەکەت لە پلانی <strong>${planKu}</strong> لە <strong>${dateKu}</strong> خۆکارانە نوێ دەبێتەوە،
          و FIB ${amountKu} بۆ ماوەی داهاتوو لە هەژمارەکەت وەردەگرێت.
        </p>
        <p style="margin:0 0 16px;">ئەگەر دەتەوێت بەردەوام بیت لە فێربوون، پێویست ناکات هیچ بکەیت.</p>
        <p style="margin:0 0 20px;">
          ئەگەر ناتەوێت نوێی بکەیتەوە، پێش ئەو بەروارە هەر کاتێک بتەوێت دەتوانیت نوێبوونەوەکە بوەستێنیت.
          تا ${dateKu} هەموو تایبەتمەندییەکانی پلانی ${planKu}ت دەمێنێت، دواتر دەگوازرێیتەوە بۆ پلانی بەخۆڕایی.
        </p>
      </div>

      <div style="padding:0 28px 28px;">
        <a href="${esc(billingUrl)}"
           style="display:inline-block;background:#f59e0b;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px;">
          Manage your subscription | <span dir="rtl" lang="ckb">بەڕێوەبردنی بەشداریکردن</span>
        </a>
      </div>

      <div style="padding:16px 28px;background:#fafbfc;border-top:1px solid #eef0f2;font-size:13px;line-height:1.6;color:#8a8f98;">
        You're receiving this because you have an active paid subscription. It is a billing
        notice, not a marketing email.
        <div dir="rtl" lang="ckb" style="margin-top:8px;text-align:right;">
          ئەم ئیمەیڵەت پێدەگات چونکە بەشداریکردنێکی پارەدراوی چالاکت هەیە. ئاگادارکردنەوەی پارەدانە، نەک ڕیکلام.
        </div>
      </div>
    </div>
  </body>
</html>`;
}
