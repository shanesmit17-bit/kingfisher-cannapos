// The privacy notice the member agrees to before any ID details are stored (version privacy-v1).
// Plain language; the owner should have it checked by their Information Officer before going live.
export default function PrivacyNotice({ business }: { business: string }) {
  return (
    <div className="notice-text">
      <h4>How {business} looks after your information</h4>
      <ul>
        <li><b>What we keep:</b> your name, contact details, date of birth, ID or passport number, a photo of your ID, a photo of you and your signature.</li>
        <li><b>Why:</b> to confirm you are 18 or older, to identify you as a member, and to keep the records the law expects of us.</li>
        <li><b>Who sees it:</b> only our staff, at any of our shops, and only what their job needs. Your ID number is encrypted and never shown in full, and every time someone opens your ID documents it is recorded.</li>
        <li><b>How long:</b> if you don't visit for 24 months your membership is archived automatically. Your ID photo, member photo and signature are deleted automatically 5 years after your membership ends.</li>
        <li><b>Your rights:</b> you can ask to see, correct or delete your information, and you can complain to the Information Regulator.</li>
        <li><b>Marketing:</b> we only send you specials if you tick the box below. You can stop at any time.</li>
      </ul>
    </div>
  );
}
