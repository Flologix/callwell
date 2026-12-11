import { Suspense } from "react";
import { Inbox } from "./Inbox";

export default function InboxPage() {
  return (
    <Suspense>
      <Inbox />
    </Suspense>
  );
}
