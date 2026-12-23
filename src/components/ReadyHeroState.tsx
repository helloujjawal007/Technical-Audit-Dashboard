import { Bug, BarChart3, Flame, ArrowRight, Search } from "lucide-react";

interface ReadyHeroStateProps {
  onSelectSample: (url: string) => void;
}

const SAMPLE_URLS = [
  { label: "GitHub", url: "https://github.com" },
  { label: "Stripe", url: "https://stripe.com" },
  { label: "Vercel", url: "https://vercel.com" },
  { label: "Tailwind CSS", url: "https://tailwindcss.com" },
];

const SUITES = [
  {
    icon: Bug,
    title: "Screaming Frog View",
    description:
      "Desktop spider layout with left filter tree, sortable URL spreadsheet, column picker, status codes, and bottom inspector.",
    accent: "bg-emerald-700 text-white",
    border: "border-emerald-200/80 hover:border-emerald-400",
    labelClass: "text-emerald-700",
    tag: "Crawl Grid",
  },
  {
    icon: BarChart3,
    title: "Ahrefs View",
    description:
      "Health Score ring, indexability bar, Error/Warning/Notice breakdown, Top Issues bars, and searchable Page Explorer.",
    accent: "bg-blue-700 text-white",
    border: "border-blue-200/80 hover:border-blue-400",
    labelClass: "text-blue-700",
    tag: "Site Audit",
  },
  {
    icon: Flame,
    title: "Semrush View",
    description:
      "Executive Site Health overview, thematic report pillars, prioritized issue remediation guide, and client-ready exports.",
    accent: "bg-orange-600 text-white",
    border: "border-orange-200/80 hover:border-orange-400",
    labelClass: "text-orange-600",
    tag: "Thematic Suite",
  },
];

export function ReadyHeroState({ onSelectSample }: ReadyHeroStateProps) {
  return (
    <div className="py-10 px-4 sm:px-6 text-center max-w-5xl mx-auto space-y-8 animate-fade-in">
      <div className="space-y-3">
        <p className="text-xs font-semibold text-slate-500">
          Three industry-standard audit interfaces in one dashboard
        </p>

        <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
          Ready to Audit Your Website
        </h2>

        <p className="text-sm text-slate-600 max-w-xl mx-auto leading-relaxed">
          Enter any URL above. After your crawl completes, switch freely between Screaming Frog, Ahrefs, and Semrush layouts using the same live audit data.
        </p>

        <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
          <span className="text-xs font-medium text-slate-400 mr-1 inline-flex items-center gap-1">
            <Search className="w-3.5 h-3.5" /> Try a sample:
          </span>
          {SAMPLE_URLS.map((sample) => (
            <button
              key={sample.url}
              type="button"
              onClick={() => onSelectSample(sample.url)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:text-slate-900 hover:border-slate-400 transition-colors cursor-pointer"
            >
              <span>{sample.label}</span>
              <ArrowRight className="w-3 h-3 text-slate-400" />
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-left">
        {SUITES.map((suite) => {
          const Icon = suite.icon;
          return (
            <div
              key={suite.title}
              className={`p-5 rounded-xl bg-white border transition-colors ${suite.border}`}
            >
              <div className="flex items-center gap-3 mb-3">
                <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${suite.accent}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <div>
                  <div className={`text-xs font-semibold ${suite.labelClass}`}>{suite.tag}</div>
                  <h3 className="text-sm font-bold text-slate-900">{suite.title}</h3>
                </div>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{suite.description}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
