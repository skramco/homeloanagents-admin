import { redirect } from "next/navigation";

/** The pipeline is the home screen. */
export default function Home() {
  redirect("/loans");
}
