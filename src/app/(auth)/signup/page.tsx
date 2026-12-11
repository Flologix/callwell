import { AuthForm } from "../AuthForm";
import { signup } from "../actions";

export default function SignupPage() {
  return (
    <AuthForm
      title="Create your workspace"
      subtitle="Get your team on one shared phone in minutes."
      action={signup}
      submit="Create workspace"
      fields={[
        { name: "orgName", label: "Company name", placeholder: "Acme Inc." },
        { name: "name", label: "Your name", placeholder: "Jane Doe" },
        { name: "email", label: "Work email", type: "email", placeholder: "you@company.com" },
        { name: "password", label: "Password", type: "password", placeholder: "At least 8 characters" },
      ]}
      footer={{ text: "Already have an account?", href: "/login", link: "Sign in" }}
    />
  );
}
