/** Only fixed codes may leave the verifier; never log tokens, claims or headers. */
export function accessFailureCode(error: unknown): string {
  const codes: Record<string, string> = {
    "Missing identity configuration": "configuration",
    "Missing or invalid token": "missing_token",
    "Invalid token": "token_format",
    "Invalid token claims": "token_claims",
    "Expired token": "token_expired",
    "Token is not active": "token_not_active",
    "Invalid token time": "token_time",
    "Identity keys unavailable": "keys_unavailable",
    "Invalid identity keys": "keys_invalid",
    "Unknown identity key": "key_unknown",
    "Invalid signature": "signature",
    "User identity required": "user_identity",
  };
  return error instanceof Error ? codes[error.message] ?? "verification_unavailable" : "verification_unavailable";
}

/** HTML navigation gets recovery controls; API clients keep their JSON 401. */
export function adminUnauthorizedResponse(request: Request): Response {
  const path = decodeURIComponent(new URL(request.url).pathname).replace(/\/{2,}/g, "/");
  const navigation = (request.method === "GET" || request.method === "HEAD")
    && (path === "/admin" || path.startsWith("/admin/"))
    && request.headers.get("accept")?.includes("text/html");
  if (!navigation) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return new Response(request.method === "HEAD" ? null : `<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>ورود به مدیریت Clinoro</title>
<style>body{margin:0;background:#f4f7f8;color:#17343b;font-family:Tahoma,Arial,sans-serif;line-height:1.9;min-height:100vh;display:grid;place-items:center}main{box-sizing:border-box;width:min(92%,480px);padding:32px;border:1px solid #dbe5e6;border-radius:20px;background:white}h1{font-size:23px}p{color:#435c62}a{display:block;text-align:center;padding:12px;margin-top:12px;border-radius:10px;background:#11666a;color:white;text-decoration:none}.secondary{background:#e8f1f1;color:#17494e}.home{background:none;color:#52666c;font-size:14px}small{display:block;color:#64767b;margin-top:20px}</style></head>
<body><main><span lang="en">CLINORO</span><h1>نشست ورود تأیید نشد</h1><p>پنل مدیریت هنوز باز نشده است. ابتدا دوباره تلاش کنید. اگر این پیام تکرار شد، از نشست قبلی خارج شوید و با ایمیل مجاز، کد ورود تازه بگیرید.</p><a href="/admin">تلاش دوباره برای ورود به پنل</a><a class="secondary" href="/cdn-cgi/access/logout">خروج از نشست قبلی</a><a class="home" href="/">بازگشت به سایت</a><small>پس از خروج، دوباره آدرس clinoromedical.com/admin را باز کنید. اگر خطا ادامه داشت، زمان وقوع آن را به پشتیبانی اطلاع دهید؛ نیازی به ارسال کد ورود نیست.</small></main></body></html>`, {
    status: 401,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}
