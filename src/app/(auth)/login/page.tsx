import { AuthForm } from "../AuthForm";
import { login } from "../actions";

export default function LoginPage() {
  return (
    <AuthForm
      title="Welcome back"
      subtitle="Sign in to your workspace."
      action={login}
      submit="Sign in"
      fields={[
        { name: "email", label: "Email", type: "email", placeholder: "you@company.com" },
        { name: "password", label: "Password", type: "password" },
      ]}
      footer={{ text: "New here?", href: "/signup", link: "Create a workspace" }}
    />
  );
}
