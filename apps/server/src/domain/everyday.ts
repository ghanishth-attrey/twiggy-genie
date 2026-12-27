/**
 * Everyday words that are never the name of a dish. Search ignores them, so "something mild for my wife, urgent plz"
 * doesn't end in "No restaurant sells wife". A test checks that no dish word is in here.
 */
export const EVERYDAY = new Set(
  // Pronouns, verbs and small words
  (
    'he she him her his hers himself herself their theirs our ours yours its myself ourselves who whom whose ' +
    'when where how these those been being did done doing having could will shall should may might must if ' +
    'because since while until although though yet either both each every none few many much least enough several ' +
    'others such own about after against along among behind beneath beside beyond during inside into off onto out ' +
    'outside through toward towards upon without still already later early earlier late ever never sometimes often ' +
    'rarely probably possibly basically literally honestly frankly seriously quite rather pretty kindly simply ' +
    'even everything especially particularly currently almost nearly nor theres whats ive id ill cant wont didnt ' +
    'doesnt isnt arent wasnt shouldnt couldnt wouldnt gonna wanna gotta ' +
    // What people do and say
    'wants wanted wanting needs needed likes liked loving love loves loved prefer prefers preferred hate hates think ' +
    'thinking thought know knows known guess hope hoping wish wondering wonder try trying look looking looks go going ' +
    'goes gone come comes coming take takes taking took taken keep keeps help helps send sends sending sent got ' +
    'getting gets buy buying bought pay paying paid spend spending spent cost costs costing tell told say saying said ' +
    'speak talk talking showing see seeing seen check checking use using used start stop finish finished ready ' +
    'work working works playing watching waiting waited reach reaches reaching receive received expect expecting ' +
    'swap swaps swapped swapping replace replaces replaced replacing remove removes removed removing delete deleted ' +
    'drop dropped change changes changed changing switch switched undo badal badlo badaldo hata hatao hatado hatana ' +
    'mention mentioned mean means meant put share sharing treat celebrate celebrating skip skipped manage ' +
    'sorry yeah yep yup nope nah wow alright welcome pls plz plzz bye thx ty ' +
    // Moods, people and occasions
    'starving starved famished tired exhausted lazy sick unwell fever headache sad happy bored stressed sleepy ' +
    'excited drunk hungover pregnant diet dieting gym money cash salary budgeted ' +
    'daughter daughters sons wife husband mother father sister sisters brother brothers colleague colleagues ' +
    'coworkers teammates roommate roommates flatmate baby babies boy boys girl girls men woman women lady ladies ' +
    'grandma grandpa grandmother grandfather parents uncle aunty aunt cousin cousins neighbour neighbours boyfriend ' +
    'girlfriend partner students student kiddo buddy pal somebody someone anybody anyone nobody everybody folks ' +
    'birthday anniversary meeting picnic movie match game trip travel train college school hostel class exam study ' +
    // Time and amount
    'midnight noon weekend weekday sunday monday tuesday wednesday thursday friday saturday tomorrow yesterday week ' +
    'month year day days hour hours hr hrs moment moments seconds times urgent urgently hurriedly ' +
    'instantly rapidly bit bits lot lots little tiny stuff thing things kind kinds type types way ways ' +
    'pair sets piece pieces full fully extra additional single per hundred thousand ' +
    'amazing awesome perfect decent fantastic excellent superb wonderful brilliant favourable suitable nicely ' +
    'real new newest latest normal regularly random particular certain various ' +
    // Hinglish
    'sa si ko ne na par pe pr ya wo woh wahan yahan vahan idhar udhar lekin magar kyunki kyuki agar toh mat matlab ' +
    'tum tumhe tu aap aapka aapke aapki aapko mai mujhko meri tera teri tere tumhara tumhari hamara hamare hamari ' +
    'hamko humein humko apna apne apni khud uska uski uske unka unke unki unko usko iska iski iske inka sab sabhi sabko ' +
    'har koi kisi kaun kaunsa kaunsi kab kahan kaha kaise kaisa kaisi kitna kitni kitne kyun kyu jaisa jaise jaisi ' +
    'chaar panch chhe wale aisa aise aisi waisa waise waisi itna itne utna saath sath baad pehle pahle fir phr bas bahut bohot bohut bht ' +
    'thodi thode zyaada jyada acchi achhi achhe acche badiya badhiya mast zabardast ekdum bilkul sirf ' +
    'de dede dedo dena dein denge lao laao lana la lelo lele lena lenge layo bhejna bhejiye bhejde bhejdo mangana ' +
    'mangate mangwana mangwado mangado khane khaane khaana khao khayenge khilao khilado khila peena pina ' +
    'karna karke karte karta karti karein kariye karde kardo kijiye banao bana batao bata bataiye dikhao dikha ' +
    'dikhaiye chahie chaahiye chahiyo ho hona hoga hogi hoge hota hoti hote hun hu raha rahi rahe rha rhi laga lage ' +
    'lagta sakta sakte sakti jaaye jaye jana gaya milega milegi milta mil dekho dekh suno ' +
    'didi bhaiya bhaiyya bhau beta bete beti bachcha bachche bachchon bacche baccho biwi pati patni maa papa mummy ' +
    'pitaji mataji dada dadi nana nani chacha chachi dost doston dosto log logon logo mehman mehmaan ghar gharwale ' +
    'chalega chalegi chalenge zara pet bhar bhara hua hui hue dusra doosra dusri doosri lagega lagegi lagenge isme ismein ' +
    'usme usmein tifin samay waqt dhanyavad dhanyavaad dhanyawad badalna badalni ruko ruk pata total bill ' +
    'daftar subah shaam sham dopahar kal parso abhie turant fatafat jhatpat jaldise ghanta ghante ghanton ' +
    'paisa paise rupaye rupaya rupay rupaiye rupee bucks neeche upar'
  ).split(' '),
);
