import type { LegalText } from "./types";

// The English text of terms.nl.ts, article by article and clause by clause: other documents refer to these
// articles by number. Change one and change the other. The Dutch text decides when the two differ (article 21).
export const termsEn: LegalText = {
  title: "General terms and conditions",
  summary:
    "The agreements between you as a customer and Nerd B.V. about the use of hackmywebsite.ai: what we deliver, what you warrant, what a test costs, what we are and are not liable for and which law applies.",
  preamble: [
    "hackmywebsite.ai is a service of Nerd B.V., established in Almere, the Netherlands, registered with the Dutch Chamber of Commerce under number 97323284, VAT number NL864514888B01. You reach us at info@hackmywebsite.ai and (+31) 6 10 71 26 55.",
    "A security test is an attack on a website, carried out with permission. Without that permission it is a criminal offence. These terms therefore lay down who gives the permission, who warrants what and who bears which risk. Read articles 6, 7, 8, 16 and 17 in particular.",
  ],
  articles: [
    {
      title: "Definitions",
      clauses: [
        {
          text: "In these terms and in the documents that belong to them:",
          items: [
            "Nerd: Nerd B.V., also trading under the name hackmywebsite.ai.",
            "Customer: the natural person or legal entity that acts in the course of a profession or business and that creates an Account or uses the Service.",
            "Service: the automated testing of the security of websites with Agents, the Portal and the Report.",
            "Account: the Customer's personal access to the Portal.",
            "Portal: the secured environment on hackmywebsite.ai in which the Customer adds domains, orders and follows Tests and receives Reports.",
            "Target Website: the domain name the Customer has added in the Portal and of which control has been established, with its www form, and everything that can be reached at that address.",
            "Test: a security test of a Target Website in the Package the Customer chooses.",
            "Package: one of the kinds of Tests Nerd offers, as described on the site at the moment of ordering.",
            "Agents: the automated systems, driven by artificial intelligence, with which Nerd runs a Test.",
            "Report: the account of the findings of a Test.",
            "Credit: the Customer's prepaid balance in the Portal.",
            "Testing authorisation: the document 'Testing authorisation and rules of engagement'.",
            "Acceptable use policy: the document 'Acceptable use policy'.",
            "Data processing agreement: the document 'Data processing agreement'.",
            "Agreement: the agreement between the Customer and Nerd, consisting of these terms, the Testing authorisation, the Acceptable use policy, the Data processing agreement and every order of a Test.",
            "In Writing: on paper, by email or by a message in the Portal.",
          ],
        },
      ],
    },
    {
      title: "Applicability and conclusion",
      clauses: [
        "These terms apply to every Account, every order, every Test and every other legal relationship between the Customer and Nerd.",
        "General terms and conditions of the Customer do not apply. Nerd expressly rejects them.",
        "The Agreement is concluded when the Customer signs in to the Portal for the first time. Every order of a Test falls under the Agreement. With every order the Customer confirms these terms, the Testing authorisation, the Acceptable use policy and the Data processing agreement again. Nerd records that confirmation with the moment, the version and the details of the request.",
        "A Test is governed by the version of the documents the Customer confirmed when ordering that Test.",
        "If the documents contradict each other, then for a Test the statement the Customer accepts when ordering comes first, then the Testing authorisation, then these terms and then the Acceptable use policy. For personal data the Data processing agreement comes first.",
        "Nerd may refuse an Account or an order without giving a reason.",
        "Departures from the Agreement apply only if Nerd has confirmed them In Writing.",
      ],
    },
    {
      title: "For business customers only",
      clauses: [
        "The Service is intended solely for those who act in the course of a profession or business. The Customer declares that it acts in that capacity and not as a consumer.",
        "Whoever enters into the Agreement for an organisation warrants that he or she is authorised to bind that organisation.",
        "Articles 6:227b(1) and 6:227c of the Dutch Civil Code do not apply.",
      ],
    },
    {
      title: "Account and report key",
      clauses: [
        "The Customer signs in with a link Nerd sends to the Customer's email address. The Customer makes sure that only authorised persons have access to that email address and to the Account.",
        "Everything that happens through the Account counts as an act of the Customer. The Customer reports a suspicion of misuse of the Account to Nerd at once.",
        "The Customer provides correct and complete details and keeps them up to date.",
        "A Report is encrypted with a report key that is made in the Customer's browser and protected with a passphrase of the Customer. Nerd does not know that passphrase and cannot restore it. If the Customer loses the passphrase, the Reports encrypted with that key can no longer be read. The Customer bears that risk.",
      ],
    },
    {
      title: "The Service",
      clauses: [
        "Nerd runs a Test with Agents, within the Package the Customer chooses. What a Package includes is stated on the site at the moment of ordering.",
        "Nerd performs the Service with care. The Agreement is an obligation to use best efforts: Nerd does not guarantee a result.",
        "Nerd decides how a Test is run, with which Agents, AI models and tools, and may engage third parties for it.",
        "A Test joins a queue and starts when its turn comes. Times Nerd states for the start, the duration or the delivery are estimates and not firm deadlines.",
        "For a Package in which a member of staff reviews the findings before the Report is released, the Report is delivered only after that review.",
        "Nerd may change the Service, the Packages and the Portal. A change to a Package does not apply to a Test that has already been ordered.",
        "Nerd aims for a Portal that is available, but does not guarantee uninterrupted availability. Nerd may take the Portal out of use temporarily for maintenance or security.",
      ],
    },
    {
      title: "Authority and obligations of the Customer",
      clauses: [
        "The Customer orders a Test only of a Target Website of which the Customer is the owner or rightful holder, or for which the Customer has been demonstrably authorised by the owner or rightful holder.",
        "The check of control over a domain in the Portal is an aid for Nerd. It does not release the Customer from its own responsibility. The Customer warrants that it is entitled to give the permission of the Testing authorisation, also when the check has succeeded.",
        {
          text: "The Customer arranges, at its own expense and risk:",
          items: [
            "the permission of third parties whose systems are involved in the Target Website, such as the hosting provider, the cloud supplier, the content delivery network and suppliers of connected services, in so far as their terms require that permission;",
            "informing those inside and outside its organisation who need to know of the Test, such as its administrators, its security team and its hosting provider;",
            "a recent and tested backup of the Target Website and the data on it, and a way to restore the Target Website;",
            "choosing a moment at which a disruption of the Target Website is acceptable to the Customer;",
            "keeping the proof of control in place until the Test is finished.",
          ],
        },
        "The Customer gives Nerd all information that matters for running the Test safely, such as special risks or fragile parts of the Target Website.",
        "The Customer complies with the Acceptable use policy.",
      ],
    },
    {
      title: "Risks of a Test",
      clauses: [
        {
          text: "A Test is a controlled attack and is never without risk, not even in a Package that only reads. The Customer knows and accepts that a Test may lead to, among other things:",
          items: [
            "delay, error messages or unavailability of the Target Website or of systems connected to it;",
            "alerts and alarms in security and monitoring systems and full log files;",
            "blocked accounts or addresses, and messages the Target Website itself sends, such as emails or notifications;",
            "test data left behind on the Target Website, and change or loss of data;",
            "confidential data, including personal data, becoming visible to the Agents.",
          ],
        },
        "The Agents are autonomous systems based on artificial intelligence. Nerd instructs and limits them as the Testing authorisation describes, but cannot guarantee that an Agent keeps to every instruction in every situation.",
        "The Customer can stop a Test in the Portal. Nerd then stops the Test as quickly as is reasonably possible. Requests already under way may still arrive.",
        "The risks of this article are for the Customer's account, subject to article 16.5. Nerd advises having a test environment tested that is the same as the real website, where that is possible.",
      ],
    },
    {
      title: "Results and the Report",
      clauses: [
        "A Test is a snapshot. The Report describes what the Agents found at the time of the Test and gives an assessment based on the evidence collected.",
        "Nerd does not guarantee that a Test finds all vulnerabilities, that every finding is correct or that the severity of a finding has been assessed correctly. That a Test finds nothing does not mean the Target Website is secure.",
        "The Report is not a certificate, not a statement that the Target Website complies with a law, standard or requirement of a third party, and not legal advice. Whether a Report can be used for a purpose of the Customer, such as an audit or an insurance policy, is for the Customer to assess.",
        "The Customer decides what to do with the findings. Fixing vulnerabilities is the Customer's responsibility. Advice in the Report is general in nature.",
        "The Report is meant for the Customer. The Customer may share it with its advisers, suppliers, insurers and supervisory authorities. The Customer does not present the Report as a guarantee by Nerd. Third parties can derive no rights from the Report.",
        "Nerd sends a code with which the Customer opens the Report. The code is valid for a limited time. As long as the Account exists, the Customer can request a new code.",
        "If it turns out after delivery that a Test was run without a valid authorisation, Nerd may withdraw the Report and make it inaccessible.",
      ],
    },
    {
      title: "Prices and payment",
      clauses: [
        "The price of a Test is the price shown when ordering. Prices are in euros and exclude VAT and other levies.",
        "The Customer pays in advance, from its Credit or by paying for the Test when ordering. Payments go through the payment service provider Nerd designates. Nerd sends invoices electronically.",
        "When ordering, the price of the Package is held. A completed Test costs that price. A Test that ends early with a partial result, or that the Customer stops while it is running, costs the work done, up to that price at most.",
        "A Test that fails on Nerd's side or ends without a usable result, or that is cancelled before it has started, costs nothing. The amount held is then released.",
        "If a completed Test ends with a clean result under the rule the Portal gives for it, Nerd keeps only the amount stated for a clean result when ordering. The rest returns to the Credit. Nerd may check a high return first.",
        "Nerd establishes what a Test has cost and whether a result is clean. Nerd's records are decisive in this, unless the Customer proves otherwise.",
        "Nerd may change prices. A change does not apply to a Test that has already been ordered.",
        "The Customer may not suspend a payment or set off a claim. If the Customer reverses a payment or disputes it with its bank or card issuer, Nerd may suspend the Account until the matter is resolved.",
      ],
    },
    {
      title: "Credit",
      clauses: [
        "Credit is an advance payment for Tests. It can only be used for the Service, is not transferable and earns no interest.",
        "Credit is valid for the period shown when topping up and on the balance page in the Portal. Credit that is held for a Test that is waiting or running does not expire before that Test has been settled. Nerd reminds the Customer of the expiry in advance.",
        "Credit that has not been used after its period of validity expires without a right to a refund.",
        "As long as purchased Credit has not been used and has not expired, Nerd refunds it at the Customer's request to the payment method it was bought with. Credit that Nerd has granted without payment is not refunded.",
        "When the Account is deleted, Nerd refunds purchased and unused Credit from the minimum amount the Portal states for this, unless an investigation into abuse is open. A lower amount is forfeited.",
      ],
    },
    {
      title: "Cancelling, stopping and suspending",
      clauses: [
        "The Customer can cancel a Test that has not started yet at no cost. The Customer can stop a running Test. The Customer then pays for the work done under article 9.3.",
        {
          text: "Nerd may refuse, postpone, interrupt or stop a Test, and block an Account or a domain, if:",
          items: [
            "there is doubt whether the Customer is entitled to have the Test run, or the proof of control has lapsed or been revoked;",
            "Nerd receives a report from a third party about the Test, or a request or instruction from a hosting provider, a network operator or a competent authority;",
            "the Test may, in Nerd's judgement, harm the Target Website, third parties or Nerd;",
            "the Customer does not comply with the Agreement, or Nerd suspects so on good grounds;",
            "the law or a court order requires it.",
          ],
        },
        "Nerd owes no compensation for a measure under the previous clause. If Nerd stops a Test for a reason that is for the Customer's account, the Customer pays for the work done. In other cases the stopped Test costs nothing.",
        "If the proof of control is no longer present when a Test starts, the Test waits. If the proof is not restored within the period the Portal states, the Test lapses at no cost.",
      ],
    },
    {
      title: "Reports from third parties",
      clauses: [
        "Nerd has a contact point for third parties who notice traffic from Nerd's scanner. Nerd handles reports as described on the page for reporting abuse.",
        "Nerd may show the reporter, the hosting provider of Nerd or of the Target Website and competent authorities that a Test was permitted. For that purpose Nerd may share the domain name, the time of the Test, the authorisation and the proof of control, with the details of the Account in so far as needed.",
        "The Customer cooperates in handling a report and answers Nerd's questions about it within the period Nerd states.",
        "If a Test turns out to have been ordered without a valid authorisation, Nerd may terminate the Agreement at once, withdraw the Report, report the matter to the rightful holder and to competent authorities, and keep the data needed for that. Article 17 then applies.",
      ],
    },
    {
      title: "Confidentiality",
      clauses: [
        "Each party keeps confidential what it receives from the other party and knows or should understand to be confidential. The findings of a Test and the Report are confidential information of the Customer.",
        "The Report is encrypted with the Customer's key. Nerd cannot read it. The short list of findings in the Portal and the progress messages are not sealed in that way. Staff of Nerd consult these only when needed for the review of a Test, for support the Customer asks for or for an investigation into abuse.",
        "The duty of confidentiality does not apply to information that was already public, that a party lawfully received from a third party, or that a party must disclose under the law or a court order. Article 12 continues to apply.",
        "Nerd may use data about Tests to improve the Service and for statistics, in so far as that data cannot be traced to the Customer or the Target Website.",
        "Nerd does not name the Customer as a reference without the Customer's permission.",
      ],
    },
    {
      title: "Intellectual property",
      clauses: [
        "All rights in the Service, the Portal, the Agents, the method and the form of the Report rest with Nerd or its licensors. The Agreement transfers no rights.",
        "The Customer may use the Report and the findings freely for its own organisation and for improving the Target Website.",
        "The Customer does not copy the Service, does not examine how the Agents work by taking them apart and does not offer the Service to third parties under its own name without Nerd's permission In Writing.",
      ],
    },
    {
      title: "Personal data",
      clauses: [
        "How Nerd handles the Customer's personal data is set out in the Privacy statement.",
        "For personal data on the Target Website the Customer is the controller and Nerd the processor. The Data processing agreement applies to it.",
        "The Customer warrants that it may have personal data on the Target Website processed by Nerd for the Test.",
      ],
    },
    {
      title: "Liability of Nerd",
      clauses: [
        "Nerd's liability, on whatever ground, is limited to compensation of direct damage and to at most the amount, excluding VAT, the Customer paid for the Test from which the damage arose. If the damage is not connected to a particular Test, the maximum is the amount the Customer paid Nerd in the three months before the damage arose. If a liability insurance of Nerd pays out a higher amount in the case concerned, that higher amount is the maximum.",
        {
          text: "Direct damage is exclusively:",
          items: [
            "the reasonable costs of establishing the cause and the extent of the damage;",
            "the reasonable costs of making a defective performance by Nerd conform to the Agreement after all;",
            "the reasonable costs of preventing or limiting damage, in so far as those costs led to a limitation of direct damage.",
          ],
        },
        "Nerd is not liable for other damage, such as consequential damage, lost turnover or profit, missed savings, damage through business interruption, reputational damage, loss, alteration or corruption of data, costs of restoring the Target Website, fines and claims of third parties.",
        {
          text: "In particular Nerd is not liable for damage:",
          items: [
            "that results from a Test run within the Testing authorisation, including the risks of article 7;",
            "because a vulnerability was not found, a finding is incorrect or the severity differs from the assessment;",
            "through decisions the Customer takes or fails to take on the basis of the Report;",
            "through abuse of a vulnerability by third parties, before, during or after a Test;",
            "because the Customer provided incorrect or incomplete details or was not entitled;",
            "through loss of the passphrase of the report key;",
            "because services of third parties, such as hosting, payment services, email and AI models, do not work or do not work properly.",
          ],
        },
        "The limitations and exclusions of this article do not apply to damage that results from intent or wilful recklessness of Nerd or of its management.",
        "Nerd is liable for a failure only after the Customer has given Nerd notice of default In Writing with a reasonable period to remedy the failure, and Nerd still fails after that.",
        "The Customer reports damage to Nerd In Writing within 30 days after discovering it or after the Customer could have discovered it. Every claim for damages lapses 12 months after the damage arose.",
        "Directors, staff and auxiliary persons of Nerd may rely on this article and on article 17 towards the Customer.",
      ],
    },
    {
      title: "Indemnity by the Customer",
      clauses: [
        {
          text: "The Customer indemnifies Nerd and its directors, staff and auxiliary persons against all claims of third parties, and compensates all damage, fines and costs, including the reasonable costs of legal assistance, connected with:",
          items: [
            "a Test of a website or system for which the Customer was not or not fully entitled to give permission, or for which a required permission of a third party was missing;",
            "incorrect or incomplete details from the Customer, including the proof of control and an authorisation;",
            "the running of a Test within the Testing authorisation, including the consequences for the Target Website, for systems of third parties connected to it and for their users;",
            "personal data on the Target Website that the Customer should not have had processed by Nerd;",
            "a breach of the Agreement or the Acceptable use policy by the Customer;",
            "the use the Customer or a third party makes of the Report or the findings.",
          ],
        },
        "Third parties include the owner and the users of the Target Website, hosting providers and other suppliers, data subjects within the meaning of privacy law, supervisory authorities and investigating authorities.",
        "The indemnity does not apply in so far as the claim results from intent or wilful recklessness of Nerd or of its management.",
        "Nerd reports a claim to the Customer as soon as possible. Nerd may conduct its own defence. The Customer gives Nerd all cooperation and information needed for it.",
        "If Nerd becomes involved, in connection with a Test, in an investigation by a supervisory or investigating authority, or if Nerd receives a complaint from a hosting provider, the Customer confirms In Writing on first request that it ordered the Test and was entitled to do so, and gives Nerd the documents that show this.",
      ],
    },
    {
      title: "Force majeure",
      clauses: [
        "Nerd is not required to perform an obligation if Nerd is hindered in doing so by a circumstance that cannot be attributed to Nerd.",
        "This includes in any case: failures of internet, power, hosting, payment services, email and AI models, failures of suppliers, the blocking of scanner addresses by third parties, attacks on Nerd's systems, measures of a government or a hosting provider, and illness of persons who cannot easily be replaced.",
        "If the force majeure lasts longer than 30 days, either party may cancel the Test concerned. The amount held is then released. Nerd owes no damages.",
      ],
    },
    {
      title: "Term and end",
      clauses: [
        "The Agreement applies for an indefinite period.",
        "The Customer can end the Agreement at any moment by deleting its Account in the Portal. The deletion takes effect after the cooling-off period the Portal states. After that the Tests and the Reports have been erased.",
        "Nerd can terminate the Agreement with a notice period of 30 days. Nerd then refunds the purchased and unused Credit.",
        "Nerd may suspend or end the Agreement without a notice period and without notice of default if the Customer breaches the Agreement or the Acceptable use policy, if a Test was ordered without a valid authorisation, if the Customer goes bankrupt or applies for a suspension of payments, or if Nerd cannot reasonably be asked to continue. Nerd may then set off its damage and costs against the Credit.",
        "Provisions that by their nature are meant to continue after the end continue to apply. These are in any case articles 8, 12, 13, 14, 16, 17 and 21.",
      ],
    },
    {
      title: "Changes to these terms",
      clauses: [
        "Nerd may change these terms and the documents that belong to them. Nerd announces a change at least 30 days in advance by email or in the Portal. A change the law requires or that is solely to the Customer's advantage may take effect at once.",
        "If the Customer does not agree with a change, the Customer can end the Agreement until the day the change takes effect. Nerd then refunds the purchased and unused Credit.",
        "A Test that has already been ordered remains governed by the version the Customer confirmed with that order.",
      ],
    },
    {
      title: "Final provisions",
      clauses: [
        "Dutch law applies to the Agreement and to everything connected with it. The United Nations Convention on Contracts for the International Sale of Goods does not apply.",
        "The parties first try to resolve a dispute by consultation. If that fails, the District Court of Midden-Nederland, the Netherlands, has exclusive jurisdiction, unless mandatory law designates another court.",
        "The Customer may not transfer rights and obligations under the Agreement without Nerd's permission In Writing. Nerd may transfer the Agreement to a legal successor or to an undertaking that continues the Service.",
        "If a provision is void or is annulled, the other provisions continue to apply. The void or annulled provision is then replaced by a provision that comes as close as possible to its purpose.",
        "Communication between the parties may be electronic. Nerd's records and log files provide full proof, unless the Customer proves otherwise.",
        "These terms have been drawn up in Dutch and in English. If the two differ, the Dutch text decides.",
        "The Customer sends complaints and questions to info@hackmywebsite.ai. Nerd responds within a reasonable period.",
      ],
    },
  ],
};
