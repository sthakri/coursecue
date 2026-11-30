export type InstallPlatform = "ios" | "android";

const instructions = {
  ios: {
    steps: [
      <>Open CourseCue in <strong>Safari</strong>. If you’re in another app’s browser, use its menu to open the page in Safari.</>,
      <>Tap <strong>Share</strong> (the square with an upward arrow). If you don’t see it, tap <strong>More</strong> next to the address bar first.</>,
      <>Choose <strong>Add to Home Screen</strong>. If it’s missing, scroll to the end of the share menu and tap <strong>Edit Actions</strong> to add it.</>,
      <>Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</>,
    ],
    note: "Notifications require the Home Screen app and iOS or iPadOS 16.4 or later. You can use the planner in Safari any time.",
    help: "Apple’s installation guide",
    url: "https://support.apple.com/guide/iphone/iphea86e5236/ios",
  },
  android: {
    steps: [
      <>Open CourseCue in <strong>Chrome</strong>. If you’re in another app’s browser, use its menu to open the page in Chrome.</>,
      <>Tap <strong>More</strong> (the three dots by the address bar), then <strong>Install and create shortcut</strong>, then <strong>Install</strong>. Some versions show <strong>Install app</strong> or <strong>Add to Home screen</strong>.</>,
      <>Follow the prompts to add CourseCue to your Home Screen.</>,
    ],
    note: "If you only see Create shortcut, check that you’re using an up-to-date version of Chrome. You can also enable notifications in Chrome without installing.",
    help: "Google’s installation guide",
    url: "https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=en",
  },
};

export default function InstallSteps({ platform }: { platform: InstallPlatform }) {
  const { steps, note, help, url } = instructions[platform];
  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed marker:font-bold marker:text-info">
        {steps.map((step, index) => <li key={index} className="pl-1">{step}</li>)}
        <li className="pl-1">Open CourseCue from its new icon and sign in. To get reminders, go to <strong>Settings</strong>, tap <strong>Enable Nudges</strong>, and allow notifications.</li>
      </ol>
      <p className="border-t border-border pt-4 text-sm leading-relaxed text-muted-foreground">{note}</p>
      <a href={url} className="inline-block text-sm text-info underline underline-offset-4" target="_blank" rel="noopener noreferrer">
        {help} (opens in a new tab)
      </a>
    </div>
  );
}
