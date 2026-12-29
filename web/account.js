import { $, el } from "./ui.js";
import { getSession, request, setUser, user, toast } from "./library-entry.js";
import { modal, button, field } from "./editor.js";

const callback = location.origin + "/auth/callback";
let client;
async function auth() {
  const config = await getSession();
  if (!config) throw Error("本站尚未配置登录服务。");
  client ??= import("./generated/auth.js").then((m) => m.createAuthClient(config));
  return client;
}

async function exchange(session, reset = false) {
  if (!session?.access_token) throw Error("登录链接已失效，请重新登录。");
  const sdk = await auth();
  try {
    const result = await request("auth/exchange", { access_token: session.access_token, reset });
    setUser(result.user);
  } finally {
    sdk.signOut({ scope: "local" }).catch(() => {});
  }
}
const errors = {
  invalid_credentials: "邮箱或密码不正确。",
  email_not_confirmed: "请先点击邮件里的验证链接。",
  weak_password: "密码强度不足，请换一个更长的密码。",
  user_already_exists: "邮箱已注册，请直接登录。",
  over_email_send_rate_limit: "验证邮件发送过于频繁，请稍后再试。",
  email_address_invalid: "请填写有效的邮箱地址。",
  validation_failed: "请检查邮箱和密码。",
};
const authError = (e) =>
  errors[e.code] || (e.status === 429 ? "操作频繁，请稍后再试。" : "登录服务暂时不可用，请稍后重试。");

const resumeKey = "sourcescout.resume";
function rememberIntent(item) {
  const hash = location.pathname.startsWith("/s/")
    ? "#topic/" + location.pathname.slice(3)
    : location.pathname.startsWith("/u/")
      ? "#shelf/" + location.pathname.slice(3)
      : location.hash;
  sessionStorage.setItem(resumeKey, JSON.stringify({ hash, item, at: Date.now() }));
}
export async function finishLogin(params) {
  const code = params.get("code");
  const flowId = params.get("sb_flow_id");
  const pending = JSON.parse(sessionStorage.getItem(resumeKey) || "null");
  sessionStorage.removeItem(resumeKey);
  if (!code || params.has("error")) throw Error("登录没有完成，请重新登录。");
  toast("正在完成登录…");
  const sdk = await auth();
  const result = await sdk.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
  if (result.error) throw Error("链接无效或已过期，请在发起验证的浏览器中重新登录。");
  if (result.data.redirectType === "recovery") return resetPassword(sdk, result.data.session);
  await exchange(result.data.session);
  toast("已登录");
  if (pending?.at > Date.now() - 1800000) {
    if (pending.hash?.startsWith("#") && pending.hash !== location.hash) {
      await new Promise((resolve) => {
        window.addEventListener("hashchange", resolve, { once: true });
        location.hash = pending.hash;
      });
    }
    return pending.item;
  }
  location.hash = "#library";
}

export async function account(next, item) {
  const config = await getSession();
  if (user) return next ? next() : profile();
  let register = false;
  const email = field("邮箱", "", 254, "you@example.com", "email");
  const name = field("昵称", "", 32, "2 至 32 个字");
  const password = field("密码", "", 256, "至少 8 个字符", "password");
  email.input.autocomplete = "email";
  email.input.autofocus = true;
  name.input.autocomplete = "nickname";
  name.input.minLength = 2;
  name.input.pattern = "[\\p{L}\\p{N}_ \\-]{2,32}";
  email.input.required = password.input.required = name.input.required = true;
  password.input.minLength = 8;
  const notice = el("div", "", "hint");
  notice.setAttribute("role", "status");
  email.input.oninput = () => notice.replaceChildren();
  function confirmation(message) {
    const address = email.input.value.trim();
    const resend = button(
      "重新发送验证邮件",
      async () => {
        resend.disabled = true;
        m.error.textContent = "";
        try {
          const sdk = await auth();
          const { error } = await sdk.resend({
            email: address,
            type: "signup",
            options: { emailRedirectTo: callback },
          });
          if (!resend.isConnected) return;
          if (error) throw Error(authError(error));
          rememberIntent(item);
          notice.textContent = "验证邮件已重新发送，请在此浏览器中打开最新的链接。";
        } catch (error) {
          if (resend.isConnected) m.error.textContent = error.message;
          resend.disabled = false;
        }
      },
      "linkButton",
    );
    notice.replaceChildren(el("p", message), resend);
  }
  const m = modal("登录", "登录", async () => {
    const sdk = await auth();
    const credentials = { email: email.input.value.trim(), password: password.input.value };
    if (register && name.input.value.trim().length < 2) throw Error("昵称至少需要两个字。");
    const result = register
      ? await sdk.signUp({
          ...credentials,
          options: { emailRedirectTo: callback, data: { username: name.input.value.trim() } },
        })
      : await sdk.signInWithPassword(credentials);
    if (result.error?.code === "email_not_confirmed") {
      confirmation(authError(result.error));
      return false;
    }
    if (result.error) throw Error(authError(result.error));
    if (!result.data.session) {
      rememberIntent(item);
      switchMode(false);
      password.input.value = "";
      confirmation("请在此浏览器中打开邮件里的验证链接，完成后即可登录。");
      return false;
    }
    sessionStorage.removeItem(resumeKey);
    await exchange(result.data.session);
    toast(register ? "账号已创建" : "已登录");
    await next?.();
  });
  $("editor").className = "accountSheet";
  m.foot.replaceChildren(m.ok);
  const forgot = button("忘记密码", () => recover(email.input.value), "linkButton forgot");
  const other = button("", () => switchMode(!register), "linkButton");
  function switchMode(signup) {
    register = signup;
    forgot.hidden = signup;
    m.heading.textContent = signup ? "注册账号" : next ? "登录后继续收藏" : "登录";
    m.ok.textContent = signup ? "创建账号" : "登录";
    other.textContent = signup ? "已有账号，去登录" : "注册新账号";
    name.wrap.hidden = name.input.disabled = !signup;
    password.input.autocomplete = signup ? "new-password" : "current-password";
    m.error.textContent = notice.textContent = "";
  }
  switchMode(false);
  const enabled = config?.providers || [];
  if (!enabled.length) {
    m.body.append(el("p", "本站尚未配置登录服务。你仍可搜索资源和浏览公开专题。"));
    m.foot.hidden = true;
  }
  if (enabled.includes("email")) {
    m.body.append(name.wrap, email.wrap, password.wrap, notice);
    const links = el("div", "", "authLinks");
    links.append(other, forgot);
    m.foot.append(links);
  } else m.ok.hidden = true;
  const providers = el("div", "", "providers");
  for (const id of enabled.filter((id) => id !== "email")) {
    const b = button(id === "github" ? "GitHub 登录" : "Google 登录", async () => {
      b.disabled = true;
      try {
        const sdk = await auth();
        rememberIntent(item);
        const result = await sdk.signInWithOAuth({ provider: id, options: { redirectTo: callback } });
        if (result.error) throw Error(authError(result.error));
      } catch (e) {
        sessionStorage.removeItem(resumeKey);
        m.error.textContent = e.message;
        b.disabled = false;
      }
    });
    if (id === "github") b.prepend(document.querySelector("header a.icon svg").cloneNode(true));
    else {
      // Official artwork from https://developers.google.com/static/identity/images/g-logo.png
      const logo = new Image(20, 20);
      logo.alt = "";
      logo.src = "/google-g.png";
      b.prepend(logo);
    }
    providers.append(b);
  }
  if (providers.children.length) m.foot.append(providers);
  m.show();
}

function recover(value) {
  const email = field("邮箱", value, 254, "you@example.com", "email");
  email.input.autocomplete = "email";
  email.input.required = email.input.autofocus = true;
  const m = modal("找回密码", "发送重设邮件", async () => {
    const sdk = await auth();
    const { error } = await sdk.resetPasswordForEmail(email.input.value.trim(), { redirectTo: callback });
    if (error) throw Error(authError(error));
    m.body.replaceChildren(el("p", "如果该邮箱已注册，你会收到重设邮件。请在此浏览器打开邮件里的链接。"));
    m.foot.replaceChildren(button("完成", () => $("editor").close(), "btn primary"));
    return false;
  });
  m.body.append(email.wrap);
  m.show();
}

function resetPassword(sdk, session) {
  $("toast").hidden = true;
  const password = field("新密码", "", 256, "至少 8 个字符", "password");
  password.input.autocomplete = "new-password";
  password.input.minLength = 8;
  password.input.required = password.input.autofocus = true;
  const m = modal("重设密码", "保存并登录", async () => {
    const { error } = await sdk.updateUser({ password: password.input.value });
    if (error)
      throw Error(error.code === "same_password" ? "请输入与旧密码不同的新密码。" : authError(error));
    const current = await sdk.getSession();
    await exchange(current.data.session || session, true);
    location.hash = "#library";
    toast("密码已更新，其他设备已退出");
  });
  m.body.append(password.wrap);
  $("editor").addEventListener("close", () => sdk.signOut({ scope: "local" }).catch(() => {}), {
    once: true,
  });
  m.show();
}

function profile() {
  const name = field("昵称", user.name, 32);
  name.input.required = true;
  const m = modal("账号设置", "保存", async () => {
    const result = await request("auth/profile", { name: name.input.value }, user.id);
    setUser(result.user);
    toast("昵称已保存");
  });
  async function signOut(all) {
    try {
      await request(all ? "auth/logout-all" : "auth/logout", {}, user.id);
      $("editor").close();
      setUser(null);
      toast("已退出登录");
    } catch (e) {
      m.error.textContent = e.message;
    }
  }
  const actions = el("div", "", "inline");
  actions.append(
    button("退出登录", () => signOut(false), "linkButton"),
    button("退出所有设备", () => signOut(true), "linkButton"),
  );
  m.body.append(el("p", user.email), name.wrap, actions);
  m.show();
}
