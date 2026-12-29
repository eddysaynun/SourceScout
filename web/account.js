import { t as tr } from "./i18n.js";
import { avatarPicker, pendingAvatar, deferAvatar } from "./avatar.js";
import { $, el, icon } from "./ui.js";
import { getSession, request, setUser, user, toast } from "./library-entry.js";
import { modal, button, field } from "./forms.js";

const callback = location.origin + "/auth/callback";
let client;
async function auth() {
  const config = await getSession();
  if (!config) throw Error(tr("本站尚未配置登录服务。"));
  client ??= import("./generated/auth.js").then((m) => m.createAuthClient(config));
  return client;
}

async function exchange(session, reset = false, avatar) {
  if (!session?.access_token) throw Error(tr("登录链接已失效，请重新登录。"));
  const sdk = await auth();
  try {
    const subject = session.user?.id;
    const result = await request("auth/exchange", {
      access_token: session.access_token,
      reset,
      avatar: avatar ?? pendingAvatar(subject),
    });
    pendingAvatar(subject, true);
    setUser(result.user);
  } finally {
    sdk.signOut({ scope: "local" }).catch(() => {});
  }
}
const errors = {
  email_address_not_authorized: "本站暂时无法向此邮箱发信，请使用第三方登录。",
  invalid_credentials: "邮箱或密码不正确。",
  email_not_confirmed: "请先点击邮件里的验证链接。",
  weak_password: "密码强度不足，请换一个更长的密码。",
  user_already_exists: "邮箱已注册，请直接登录。",
  over_email_send_rate_limit: "验证邮件发送过于频繁，请稍后再试。",
  email_address_invalid: "请填写有效的邮箱地址。",
  validation_failed: "请检查邮箱和密码。",
};
const authError = (e) =>
  tr(errors[e.code]) ||
  (e.status === 429 ? tr("操作频繁，请稍后再试。") : tr("登录服务暂时不可用，请稍后重试。"));

const resumeKey = "sourcescout.resume";
function rememberIntent(item) {
  const hash = location.pathname.startsWith("/s/")
    ? "#topic/" + location.pathname.slice(3)
    : location.pathname.startsWith("/u/")
      ? "#shelf/" + location.pathname.slice(3)
      : /^#(login|register)$/.test(location.hash)
        ? "#library"
        : location.hash;
  sessionStorage.setItem(resumeKey, JSON.stringify({ hash, item, at: Date.now() }));
}
export async function finishLogin(params) {
  const code = params.get("code");
  const flowId = params.get("sb_flow_id");
  const pending = JSON.parse(sessionStorage.getItem(resumeKey) || "null");
  sessionStorage.removeItem(resumeKey);
  if (!code || params.has("error")) throw Error(tr("登录没有完成，请重新登录。"));
  toast(tr("正在完成登录…"));
  const sdk = await auth();
  const result = await sdk.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
  if (result.error) throw Error(tr("链接无效或已过期，请在发起验证的浏览器中重新登录。"));
  if (result.data.redirectType === "recovery") return resetPassword(sdk, result.data.session);
  await exchange(result.data.session);
  toast(tr("已登录"));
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

function credential(label, glyph, autocomplete, type = "text", max = 256) {
  const wrap = el("div", "", "credential");
  const input = el("input");
  input.type = type;
  input.autocomplete = autocomplete;
  input.name = autocomplete;
  input.required = true;
  input.maxLength = max;
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  wrap.append(icon(glyph, 20), input);
  const mask = () => {
    const hidden = input.type === "password";
    reveal.replaceChildren(icon(hidden ? "eye" : "eyeOff", 19));
    const action = hidden ? tr("显示{field}", { field: label }) : tr("隐藏{field}", { field: label });
    reveal.setAttribute("aria-label", action);
    reveal.title = action;
  };
  let reveal;
  if (type === "password") {
    input.spellcheck = false;
    input.autocapitalize = "none";
    reveal = button(
      "",
      () => {
        input.type = input.type === "password" ? "text" : "password";
        mask();
      },
      "icon reveal",
    );
    // Keep the caret and software keyboard in place when switching visibility.
    reveal.onmousedown = (event) => event.preventDefault();
    mask();
    wrap.append(reveal);
  }
  return {
    wrap,
    input,
    conceal() {
      if (reveal) {
        input.type = "password";
        mask();
      }
    },
  };
}

function accountSheet(m) {
  $("editor").className = "accountSheet";
  const form = m.body.closest("form");
  form.autocomplete = "on";
  form.method = "post";
  // Announce the sheet without focusing a destructive-looking close control
  // or opening the on-screen keyboard before the user chooses an input.
  if (matchMedia("(pointer:coarse)").matches) {
    m.heading.tabIndex = -1;
    m.heading.autofocus = true;
  }
  m.foot.replaceChildren(m.ok);
}

// Mobile keyboards may shrink the visual viewport without changing 100dvh.
// Keep the sheet within the visible area while avoiding changes during pinch zoom.
function fitKeyboard() {
  const editor = $("editor");
  const view = window.visualViewport;
  if (!editor.open || !editor.classList.contains("accountSheet")) return;
  if (!view || Math.abs(view.scale - 1) > 0.01 || window.innerHeight - view.height < 100) {
    editor.style.removeProperty("--visible-height");
    editor.style.removeProperty("--keyboard-inset");
    return;
  }
  editor.style.setProperty("--visible-height", view.height + "px");
  editor.style.setProperty(
    "--keyboard-inset",
    Math.max(0, window.innerHeight - view.height - view.offsetTop) + "px",
  );
  if (editor.contains(document.activeElement) && document.activeElement.matches("input")) {
    document.activeElement.scrollIntoView({ block: "nearest" });
  }
}
window.visualViewport?.addEventListener("resize", fitKeyboard);
$("editor").addEventListener("close", () => {
  $("editor").style.removeProperty("--visible-height");
  $("editor").style.removeProperty("--keyboard-inset");
});

export async function account(next, item, address = "") {
  const config = await getSession();
  if (user) return next ? next() : profile();
  let register = false;
  const email = credential(tr("邮箱"), "mail", "email", "email", 254);
  email.input.value = address;
  const name = credential(tr("昵称"), "person", "nickname", "text", 32);
  const avatar = avatarPicker(name.input);
  const password = credential(tr("密码"), "lock", "current-password", "password");
  const confirm = credential(tr("确认密码"), "shield", "new-password", "password");
  confirm.input.name = "confirm-password";
  name.input.minLength = 2;
  name.input.pattern = "[\\p{L}\\p{N}_ \\-]{2,32}";
  name.input.title = tr("昵称需为 2 至 32 个字，可使用汉字、字母、数字、空格、横线和下划线。");
  password.input.oninput = confirm.input.oninput = () => {
    confirm.input.removeAttribute("aria-invalid");
    m.error.textContent = "";
  };
  const notice = el("div", "", "hint");
  notice.setAttribute("role", "status");
  email.input.oninput = () => {
    notice.replaceChildren();
    m.error.textContent = "";
  };
  function confirmation(message) {
    const address = email.input.value.trim();
    const resend = button(
      tr("重新发送验证邮件"),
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
          notice.textContent = tr("验证邮件已重新发送，请在此浏览器中打开最新的链接。");
        } catch (error) {
          if (resend.isConnected) m.error.textContent = error.message;
          resend.disabled = false;
        }
      },
      "linkButton",
    );
    notice.replaceChildren(el("p", message), resend);
  }
  const m = modal(tr("登录"), tr("登录"), async () => {
    if (register && password.input.value !== confirm.input.value) {
      confirm.input.setAttribute("aria-invalid", "true");
      m.error.textContent = tr("两次输入的密码不一致。");
      requestAnimationFrame(() => confirm.input.focus());
      return false;
    }
    const sdk = await auth();
    const credentials = { email: email.input.value.trim(), password: password.input.value };
    if (register && name.input.value.trim().length < 2) throw Error(tr("昵称至少需要两个字。"));
    const image = register ? avatar.value() : undefined;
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
      const kept = deferAvatar(result.data.user?.id, image);
      confirmation(
        tr("请在此浏览器中打开邮件里的验证链接，完成后即可登录。") +
          (kept ? "" : tr("本机无法暂存头像，登录后可在账号设置中上传。")),
      );
      return false;
    }
    sessionStorage.removeItem(resumeKey);
    await exchange(result.data.session, false, image);
    toast(register ? tr("账号已创建") : tr("已登录"));
    await next?.();
  });
  accountSheet(m);
  const forgot = button(tr("忘记密码"), () => recover(email.input.value, next, item), "linkButton forgot");
  const other = button(
    "",
    () => {
      switchMode(!register);
      if (matchMedia("(pointer:fine)").matches) (register ? name : email).input.focus();
      m.body.closest("form").scrollTop = 0;
    },
    "linkButton",
  );
  const links = el("div", "", "authLinks");
  links.append(other);
  function switchMode(signup) {
    register = signup;
    if (/^#(login|register)$/.test(location.hash))
      history.replaceState(history.state, "", signup ? "#register" : "#login");
    forgot.hidden = signup;
    m.heading.textContent = signup ? tr("注册账号") : next ? tr("登录后继续收藏") : tr("欢迎回来");
    m.ok.textContent = signup ? tr("创建账号") : tr("登录");
    other.textContent = signup ? tr("已有账号，去登录") : tr("注册新账号");
    avatar.wrap.hidden = name.wrap.hidden = name.input.disabled = !signup;
    confirm.wrap.hidden = confirm.input.disabled = !signup;
    confirm.input.value = "";
    confirm.input.removeAttribute("aria-invalid");
    password.conceal();
    confirm.conceal();
    password.input.minLength = signup ? 8 : 1;
    password.input.name = password.input.autocomplete = signup ? "new-password" : "current-password";
    m.error.textContent = notice.textContent = "";
  }
  const enabled = config?.providers || [];
  const hasEmail = enabled.includes("email");
  switchMode(hasEmail && location.hash === "#register");
  if (hasEmail && matchMedia("(pointer:fine)").matches) (register ? name : email).input.autofocus = true;
  if (!enabled.length) {
    m.body.append(el("p", tr("本站尚未配置登录服务。")));
    m.foot.hidden = true;
  }
  if (hasEmail) {
    m.body.append(avatar.wrap, name.wrap, email.wrap, password.wrap, confirm.wrap, forgot, notice);
  } else m.ok.hidden = m.ok.disabled = true;
  const providers = el("div", "", "providers");
  for (const id of ["google", "github"].filter((id) => enabled.includes(id))) {
    const label = id === "github" ? tr("GitHub 登录") : tr("Google 登录");
    const b = button("", async () => {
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
    b.title = label;
    b.setAttribute("aria-label", label);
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
  if (providers.children.length) {
    if (hasEmail) m.foot.append(el("div", tr("或"), "authDivider"));
    m.foot.append(providers);
  }
  if (hasEmail) m.foot.append(links);
  m.show();
}

function recover(value, next, item) {
  const email = credential(tr("邮箱"), "mail", "email", "email", 254);
  email.input.value = value;
  email.input.autofocus = matchMedia("(pointer:fine)").matches;
  const back = button(tr("返回登录"), () => account(next, item, email.input.value), "linkButton");
  const m = modal(tr("找回密码"), tr("发送重设邮件"), async () => {
    const sdk = await auth();
    const { error } = await sdk.resetPasswordForEmail(email.input.value.trim(), { redirectTo: callback });
    if (error) throw Error(authError(error));
    m.body.replaceChildren(el("p", tr("如果该邮箱已注册，你会收到重设邮件。请在此浏览器打开邮件里的链接。")));
    m.foot.replaceChildren(back);
    requestAnimationFrame(() => back.focus());
    return false;
  });
  accountSheet(m);
  m.body.append(email.wrap);
  m.foot.append(back);
  m.show();
}

function resetPassword(sdk, session) {
  $("toast").hidden = true;
  const password = credential(tr("新密码"), "lock", "new-password", "password");
  password.input.minLength = 8;
  password.input.required = true;
  password.input.autofocus = matchMedia("(pointer:fine)").matches;
  const m = modal(tr("重设密码"), tr("保存并登录"), async () => {
    const { error } = await sdk.updateUser({ password: password.input.value });
    if (error)
      throw Error(error.code === "same_password" ? tr("请输入与旧密码不同的新密码。") : authError(error));
    const current = await sdk.getSession();
    await exchange(current.data.session || session, true);
    location.hash = "#library";
    toast(tr("密码已更新，其他设备已退出"));
  });
  accountSheet(m);
  m.body.append(password.wrap);
  $("editor").addEventListener("close", () => sdk.signOut({ scope: "local" }).catch(() => {}), {
    once: true,
  });
  m.show();
}

function profile() {
  const name = field(tr("昵称"), user.name, 32);
  const avatar = avatarPicker(name.input, user);
  name.input.required = true;
  const m = modal(tr("账号设置"), tr("保存"), async () => {
    const result = await request("auth/profile", { name: name.input.value, avatar: avatar.value() }, user.id);
    setUser(result.user);
    toast(tr("个人资料已保存"));
  });
  async function signOut(all) {
    try {
      await request(all ? "auth/logout-all" : "auth/logout", {}, user.id);
      $("editor").close();
      setUser(null);
      toast(tr("已退出登录"));
    } catch (e) {
      m.error.textContent = e.message;
    }
  }
  const actions = el("div", "", "inline");
  actions.append(
    button(tr("退出登录"), () => signOut(false), "linkButton"),
    button(tr("退出所有设备"), () => signOut(true), "linkButton"),
  );
  m.body.append(avatar.wrap, el("p", user.email, "hint"), name.wrap, actions);
  m.show();
}
