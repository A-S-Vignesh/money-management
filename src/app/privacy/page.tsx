import { pageMetadata } from "../siteConfig";

export const metadata = pageMetadata({
  title: "Privacy Policy",
  description:
    "What data Money Nest collects, how it is protected, and your rights to export or delete it.",
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <main className="max-w-4xl mx-auto px-6 py-12 text-gray-800 dark:text-gray-200">
      <h1 className="text-3xl font-bold mb-6">Privacy Policy</h1>
      <p className="mb-4">
        At <strong>Money Nest</strong>, your privacy is important to us. This
        Privacy Policy explains how we collect, use, and protect your personal
        information when you use our website and services.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        1. Information We Collect
      </h2>
      <p className="mb-4">
        We may collect personal information such as your name, email address,
        and account details when you register. Additionally, we collect
        financial data that you voluntarily provide to track expenses, budgets,
        and goals. We may also collect non-identifiable information like browser
        type, device, and usage patterns.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        2. How We Use Your Information
      </h2>
      <p className="mb-4">
        The information we collect is used to provide and improve our services,
        personalize your experience, ensure account security, and send important
        updates. We do not sell or rent your personal data to third parties.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        3. Cookies & Tracking
      </h2>
      <p className="mb-4">
        Money Nest may use cookies, local storage, or similar technologies to
        remember your preferences, improve functionality, and analyze usage. You
        can control cookies through your browser settings, but disabling them
        may affect certain features of the app.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">4. Data Security</h2>
      <p className="mb-4">
        We use reasonable technical and organizational measures to protect your
        personal information. However, no online platform is 100% secure, and we
        cannot guarantee absolute security of your data.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        5. Sharing of Information
      </h2>
      <p className="mb-4">
        We may share your data with trusted third-party services (such as
        authentication providers, hosting services, or analytics tools) to help
        operate our platform. These partners are required to protect your data
        and use it only for the agreed purpose.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">6. Your Rights</h2>
      <p className="mb-2">
        You can exercise the following rights yourself, directly from the app
        under <strong>Settings → Data &amp; Privacy</strong>:
      </p>
      <ul className="list-disc pl-6 mb-4 space-y-1">
        <li>
          <strong>Export your data</strong> — download a JSON file of every
          record we hold about you (profile, accounts, transactions, budgets,
          goals, holdings, notifications).
        </li>
        <li>
          <strong>Delete your account</strong> — permanently erase your
          profile and all associated data. This is immediate and cannot be
          undone.
        </li>
      </ul>
      <p className="mb-4">
        Depending on your location, you may also have rights to correct your
        data, restrict its processing, or withdraw consent. Email us at the
        address below to exercise those.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        7. Changes to this Policy
      </h2>
      <p className="mb-4">
        We may update this Privacy Policy from time to time. Any changes will be
        reflected on this page with an updated date. Continued use of the
        platform after changes means you accept the updated policy.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">8. Contact Us</h2>
      <p>
        If you have any questions about this Privacy Policy, please contact us
        at{" "}
        <a
          href="mailto:support@codolve.com"
          className="text-indigo-600 dark:text-indigo-300 underline"
        >
          support@codolve.com
        </a>
        .
      </p>
    </main>
  );
}
