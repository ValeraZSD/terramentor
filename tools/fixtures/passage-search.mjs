// Passages and questions for tools/passage-search-gates.mjs.
//
// Every right passage was chosen by reading the question and the passages,
// never by asking the search. `right: null` is a question no passage answers:
// the search hands over nothing. A question is worded the way a learner types
// it, so it seldom repeats the passage's own words or endings.

/** One document per key; each passage is one stored chunk: [key, text]. */
export const DOCUMENTS = {
    'Cell biology.pdf': [
        ['en-atp', 'Mitochondria release the energy stored in glucose. In the presence of oxygen the inner membrane pumps protons, and their return through ATP synthase drives the production of most of the ATP a cell uses.'],
        ['en-enzyme', 'Each enzyme has an active site whose shape fits its substrate. Above roughly 45 °C the protein unfolds and the active site loses its shape: the enzyme is denatured and the reaction slows down sharply.'],
        ['en-osmosis', 'Osmosis is the net movement of water through a partially permeable membrane, from a dilute solution to a more concentrated one. A plant cell placed in pure water swells until its wall pushes back.'],
        ['en-mitosis', 'During metaphase the chromosomes line up along the middle of the cell. In anaphase the sister chromatids are pulled apart to opposite poles, so each daughter nucleus receives an identical set.'],
        ['en-light', 'The light-dependent reactions take place in the thylakoids. Chlorophyll absorbs light, water is split, and oxygen is given off as a by-product, while ATP and NADPH carry the captured energy to the Calvin cycle.'],
        ['en-dna', 'Before a cell divides, helicase unwinds the double helix and DNA polymerase adds matching nucleotides to each strand. Replication is semi-conservative: every new molecule keeps one old strand.'],
        ['en-selection', 'Individuals vary, and some of that variation is inherited. Those better suited to their surroundings leave more offspring, so over many generations favourable traits become common. Darwin called this natural selection.'],
        ['en-tcell', "Helper T-cells recognise an antigen on another cell's surface and release cytokines. Killer T-cells destroy infected body cells directly, whereas B-cells secrete antibodies."],
    ],
    'Digital logic notes.md': [
        ['en-and', 'An AND gate gives a high output only when both of its inputs are high. Its truth table has a single row with a 1 in the output column.'],
        ['en-demorgan', "De Morgan's laws: the complement of a product is the sum of the complements, and the complement of a sum is the product of the complements. They let any circuit be redrawn with NAND gates only."],
        ['en-flipflop', 'A flip-flop stores one bit. A D flip-flop copies its input to its output on the rising edge of the clock and holds it until the next edge.'],
    ],
    'Europe since 1900.pdf': [
        ['en-versailles', 'The treaty signed at Versailles in June 1919 made Germany accept responsibility for the war, pay reparations and give up Alsace-Lorraine. Many Germans saw it as a dictated peace.'],
        ['en-marshall', 'From 1948 the United States sent some 13 billion dollars of aid to Western Europe under the Marshall Plan, to rebuild industry and to keep communist parties from winning power.'],
        ['en-wall', 'The Berlin Wall went up in August 1961 to stop East Germans leaving for the West. It fell on 9 November 1989 after weeks of protest.'],
    ],
    'Natuur en maatschappij.pdf': [
        ['nl-water', 'Door de warmte van de zon verdampt water uit zeeën en meren. Hoog in de lucht koelt de waterdamp af en ontstaan wolken. De neerslag stroomt via rivieren terug naar zee.'],
        ['nl-gravity', 'De zwaartekracht trekt elk voorwerp naar het middelpunt van de aarde. Zonder luchtweerstand vallen een veer en een hamer even snel, met een versnelling van 9,8 m/s².'],
        ['nl-law', 'De Tweede Kamer controleert de regering en kan een minister met een motie van wantrouwen naar huis sturen. Wetsvoorstellen gaan daarna naar de Eerste Kamer, die ze alleen kan aannemen of verwerpen.'],
        ['nl-voc', 'De Verenigde Oost-Indische Compagnie werd in 1602 opgericht en kreeg het alleenrecht op de handel in specerijen. Het was de eerste onderneming die aandelen aan het publiek verkocht.'],
        ['nl-heart', 'De rechterkamer van het hart pompt zuurstofarm bloed naar de longen. De linkerkamer pompt zuurstofrijk bloed door de aorta naar de rest van het lichaam; haar wand is daarom dikker.'],
        ['nl-dijk', 'Na de watersnoodramp van 1953 besloot Nederland tot de Deltawerken: dammen, sluizen en stormvloedkeringen die Zeeland tegen de zee beschermen.'],
    ],
    'Школьный конспект.docx': [
        ['ru-newton', 'Второй закон Ньютона: ускорение тела прямо пропорционально равнодействующей силе и обратно пропорционально массе тела. Если масса вдвое больше, при той же силе ускорение вдвое меньше.'],
        ['ru-photo', 'Фотосинтез протекает в хлоропластах. Растения поглощают углекислый газ и воду, а на свету образуют глюкозу и выделяют кислород.'],
        ['ru-serf', 'Манифест 19 февраля 1861 года отменил крепостное право. Крестьяне получили личную свободу, но за землю должны были платить выкупные платежи.'],
        ['ru-case', 'Винительный падеж отвечает на вопросы «кого?» и «что?» и обозначает прямой объект действия. У одушевлённых существительных мужского рода он совпадает с родительным.'],
        ['ru-hole', 'Чёрная дыра образуется, когда массивная звезда исчерпывает топливо и сжимается. Границу, из-за которой не выходит даже свет, называют горизонтом событий.'],
        ['ru-acid', 'Кислоты реагируют с основаниями с образованием соли и воды. Такую реакцию называют нейтрализацией; лакмус в кислой среде краснеет.'],
    ],
    '课堂笔记.pdf': [
        ['zh-photo', '光合作用在叶绿体中进行。植物吸收二氧化碳和水,利用阳光合成葡萄糖,并释放出氧气。'],
        ['zh-newton', '牛顿第二定律指出,物体的加速度与所受的合力成正比,与物体的质量成反比,方向与合力的方向相同。'],
        ['zh-qin', '公元前221年,秦始皇统一六国,建立了中国历史上第一个中央集权的王朝,并统一了文字、货币和度量衡。'],
        ['zh-water', '太阳加热使海水蒸发,水蒸气上升遇冷凝结成云,再以雨或雪的形式落回地面,经河流流回海洋。'],
        ['zh-price', '在其他条件不变时,商品价格上升,需求量减少,供给量增加。供给与需求相等时的价格称为均衡价格。'],
        ['zh-heart', '心脏分为四个腔。左心室把含氧丰富的血液送往全身,右心室把血液送往肺部。'],
    ],
};

/** [question, the right passage's key or null, language]. */
export const QUESTIONS = [
    ['What happens to an enzyme when it gets too hot?', 'en-enzyme', 'en'],
    ["Why doesn't a plant cell burst when I put it in pure water?", 'en-osmosis', 'en'],
    ['Where does the oxygen in photosynthesis come from - the water or the CO2?', 'en-light', 'en'],
    ['What does an AND gate do?', 'en-and', 'en'],
    ['what is "semi-conservative" replication', 'en-dna', 'en'],
    ["I don't get De Morgan's laws, can you explain them?", 'en-demorgan', 'en'],
    ['Can you explain what T-cells NEAR an infected cell do?', 'en-tcell', 'en'],
    ['What did Germany have to accept in the Treaty of Versailles (1919)?', 'en-versailles', 'en'],
    ['How much money was in the Marshall Plan?', 'en-marshall', 'en'],
    ['How do chromosomes separate during cell division?', 'en-mitosis', 'en'],
    ["Hi! I was reading my book yesterday evening and got really stuck on one page. Why does the enzyme lose its shape, and what has the active site got to do with it?", 'en-enzyme', 'en'],
    ['Привет! Вчера вечером читал конспект и совсем запутался, помоги разобраться: почему растения на свету выделяют кислород, а не углекислый газ?', 'ru-photo', 'ru'],
    ['Good morning! My teacher asked us to prepare a short talk for Friday about our favourite holiday, can you help me write a nice opening sentence?', null, 'en'],

    ['Hoe ontstaan wolken eigenlijk?', 'nl-water', 'nl'],
    ["Waarom vallen een veer en een hamer even snel als er geen lucht is?", 'nl-gravity', 'nl'],
    ['Wat is een motie van wantrouwen?', 'nl-law', 'nl'],
    ["Wanneer is de VOC - de Oost-Indische Compagnie - opgericht?", 'nl-voc', 'nl'],
    ["Waarom is de wand van de linkerkamer dikker dan die van de rechterkamer?", 'nl-heart', 'nl'],
    ["Wat deed Nederland na de ramp in de jaren '50 om Zeeland te beschermen?", 'nl-dijk', 'nl'],

    ['Как связаны ускорение, сила и масса?', 'ru-newton', 'ru'],
    ['Что растения выделяют при фотосинтезе?', 'ru-photo', 'ru'],
    ['Когда отменили крепостное право?', 'ru-serf', 'ru'],
    ['На какие вопросы отвечает винительный падеж?', 'ru-case', 'ru'],
    ['Как появляются черные дыры?', 'ru-hole', 'ru'],
    ['Что получится, если смешать кислоту с основанием?', 'ru-acid', 'ru'],

    ['光合作用是在哪里进行的?', 'zh-photo', 'zh'],
    ['什么是牛顿第二定律?', 'zh-newton', 'zh'],
    ['秦始皇统一了什么?', 'zh-qin', 'zh'],
    ['云是怎么形成的?为什么会下雨?', 'zh-water', 'zh'],
    ['价格上升的时候需求会怎么变化?', 'zh-price', 'zh'],
    ['左心室有什么作用?', 'zh-heart', 'zh'],

    ['What is the capital of Mongolia?', null, 'en'],
    ['How do I bake a sourdough bread?', null, 'en'],
    ["What's the best way to learn guitar in a month?", null, 'en'],
    ['Hoe laat vertrekt de trein naar Utrecht?', null, 'nl'],
    ['Кто выиграл чемпионат мира по хоккею?', null, 'ru'],
    ['红烧肉怎么做?', null, 'zh'],
    ['Explain this again?', null, 'en'],
    ['为什么?', null, 'zh'],
];

// The second set: other languages and other questions, written before the
// search was changed and measured only once its rules were settled.
export const HELD_OUT_DOCUMENTS = {
    'Schulheft.pdf': [
        ['de-volt', 'Das ohmsche Gesetz verbindet Spannung, Stromstärke und Widerstand: U = R · I. Verdoppelt man die Spannung an einem festen Widerstand, verdoppelt sich auch der Strom.'],
        ['de-roman', 'Karl der Große wurde im Jahr 800 in Rom von Papst Leo III. zum Kaiser gekrönt. Sein Reich umfasste weite Teile Westeuropas.'],
        ['de-cell', 'Pflanzenzellen besitzen im Gegensatz zu Tierzellen eine Zellwand aus Zellulose, Chloroplasten und eine große Vakuole.'],
    ],
    'Cours.pdf': [
        ['fr-revolution', "La prise de la Bastille, le 14 juillet 1789, marque le début de la Révolution. En août, l'Assemblée abolit les privilèges de la noblesse."],
        ['fr-volcan', "Un volcan entre en éruption lorsque le magma, chargé de gaz, remonte vers la surface sous l'effet de la pression."],
        ['fr-subj', "Le subjonctif s'emploie après « bien que », « pour que » et après les verbes de volonté ou de doute."],
    ],
    'ノート.pdf': [
        ['ja-earthquake', '地震はプレートの境界にたまったひずみが一気に解放されることで発生する。震源の真上の地表の点を震央という。'],
        ['ja-meiji', '1868年の明治維新により江戸幕府の支配が終わり、政府は廃藩置県や学制などの近代化政策を進めた。'],
        ['ja-particle', '助詞「は」は文の主題を示し、「が」は主語を示す。新しい情報には「が」を使うことが多い。'],
    ],
    '공책.pdf': [
        ['ko-photo', '광합성은 엽록체에서 일어난다. 식물은 이산화탄소와 물을 흡수하고 빛을 이용해 포도당을 만들며 산소를 내보낸다.'],
        ['ko-sejong', '세종대왕은 1443년에 훈민정음을 창제하였다. 백성이 쉽게 글을 배우게 하려는 뜻이었다.'],
        ['ko-inertia', '관성은 물체가 원래의 운동 상태를 유지하려는 성질이다. 질량이 클수록 관성도 크다.'],
    ],
    'สมุดบันทึก.pdf': [
        ['th-water', 'เมื่อดวงอาทิตย์ทำให้น้ำทะเลระเหย ไอน้ำจะลอยขึ้นและควบแน่นเป็นเมฆ ก่อนตกลงมาเป็นฝน'],
        ['th-heart', 'หัวใจมีสี่ห้อง ห้องล่างซ้ายสูบฉีดเลือดที่มีออกซิเจนไปเลี้ยงทั่วร่างกาย'],
        ['th-ayutthaya', 'กรุงศรีอยุธยาก่อตั้งขึ้นใน พ.ศ. 1893 โดยสมเด็จพระรามาธิบดีที่ 1 และเสียกรุงครั้งที่สองใน พ.ศ. 2310'],
    ],
    'Defter.pdf': [
        ['tr-heat', 'Isı, sıcaklıkları farklı iki madde arasında aktarılan enerjidir. Isı her zaman sıcak maddeden soğuk maddeye doğru akar.'],
        ['tr-republic', 'Cumhuriyet 29 Ekim 1923 tarihinde ilan edildi ve Mustafa Kemal ilk cumhurbaşkanı seçildi.'],
        ['tr-lung', 'Akciğerlerdeki alveoller oksijenin kana geçmesini, karbondioksitin ise kandan atılmasını sağlar.'],
    ],
    'دفتر.pdf': [
        ['ar-heart', 'يتكون القلب من أربع حجرات. يضخ البطين الأيسر الدم الغني بالأكسجين إلى جميع أنحاء الجسم.'],
        ['ar-water', 'تتبخر مياه البحار بفعل حرارة الشمس، ثم يتكاثف البخار مكونا الغيوم التي يسقط منها المطر.'],
    ],
    'कॉपी.pdf': [
        ['hi-photo', 'प्रकाश संश्लेषण पौधों की हरी पत्तियों में होता है। पौधे कार्बन डाइऑक्साइड और पानी से ग्लूकोज़ बनाते हैं और ऑक्सीजन छोड़ते हैं।'],
        ['hi-ashoka', 'कलिंग युद्ध के बाद सम्राट अशोक ने बौद्ध धर्म अपनाया और हिंसा का त्याग किया।'],
    ],
};

export const HELD_OUT_QUESTIONS = [
    ['Was passiert mit dem Strom, wenn ich die Spannung verdopple?', 'de-volt', 'de'],
    ['Wer hat Karl den Großen zum Kaiser gekrönt?', 'de-roman', 'de'],
    ['Was unterscheidet eine Pflanzenzelle von einer Tierzelle?', 'de-cell', 'de'],
    ["Pourquoi un volcan entre-t-il en éruption ?", 'fr-volcan', 'fr'],
    ["Qu'est-ce qui s'est passé le 14 juillet 1789 ?", 'fr-revolution', 'fr'],
    ["Quand est-ce qu'on utilise le subjonctif ?", 'fr-subj', 'fr'],
    ['地震はなぜ起きるのですか?', 'ja-earthquake', 'ja'],
    ['明治維新で何が変わりましたか?', 'ja-meiji', 'ja'],
    ['「は」と「が」の助詞の違いは何?', 'ja-particle', 'ja'],
    ['광합성이 일어나는 곳은 어디인가요?', 'ko-photo', 'ko'],
    ['훈민정음은 누가 만들었어요?', 'ko-sejong', 'ko'],
    ['관성이 뭐예요?', 'ko-inertia', 'ko'],
    ['เมฆเกิดขึ้นได้อย่างไร?', 'th-water', 'th'],
    ['หัวใจมีกี่ห้อง?', 'th-heart', 'th'],
    ['กรุงศรีอยุธยาก่อตั้งเมื่อไร?', 'th-ayutthaya', 'th'],
    ['Isı hangi yönde akar?', 'tr-heat', 'tr'],
    ["Türkiye'nin ilk cumhurbaşkanı kimdi?", 'tr-republic', 'tr'],
    ['Alveollerin görevi nedir?', 'tr-lung', 'tr'],
    ['كيف يتكون المطر؟', 'ar-water', 'ar'],
    ['ما وظيفة البطين الأيسر في القلب؟', 'ar-heart', 'ar'],
    ['पौधे ऑक्सीजन कैसे छोड़ते हैं?', 'hi-photo', 'hi'],
    ['अशोक ने बौद्ध धर्म क्यों अपनाया?', 'hi-ashoka', 'hi'],
    ['How does a D flip-flop remember a bit?', 'en-flipflop', 'en'],
    ['When did the Berlin Wall fall, and why was it built?', 'en-wall', 'en'],
    ["What's Darwin's idea about how traits spread?", 'en-selection', 'en'],
    ['Where in the cell is most of the ATP made?', 'en-atp', 'en'],

    ['Wie viel kostet ein Flug nach Lissabon?', null, 'de'],
    ['Quelle est la recette de la ratatouille ?', null, 'fr'],
    ['おすすめのラーメン屋はどこですか?', null, 'ja'],
    ['오늘 서울 날씨 어때요?', null, 'ko'],
    ['Bugün hava nasıl olacak?', null, 'tr'],
    ['Which laptop should I buy for video editing?', null, 'en'],
    ['Who won the football match yesterday?', null, 'en'],
];

// The third set: how a request is worded around its subject, and words the
// index cuts or cannot shorten.
export const WORDING_DOCUMENTS = {
    'Wording.md': [
        ['hi-mother', 'माँ का दूध शिशु को रोगों से बचाता है।'],
        ['hi-mumbai', 'मुंबई भारत का सबसे बड़ा नगर है और समुद्र के किनारे बसा है।'],
        ['ko-acid', '산은 푸른 리트머스 종이를 붉게 바꾸고, 염은 중화 반응에서 생긴다.'],
        ['ko-circuit', '회로에 전류가 흐르면 전구에 불이 켜진다.'],
        ['ko-density', '밀도는 질량을 부피로 나눈 값이다.'],
        ['ko-wheat', '밀은 가을에 심어 여름에 거두며, 밀을 빻아 빵을 만든다.'],
        ['ko-honey', '꿀이 오래 두어도 상하지 않는다.'.normalize('NFD')],
        ['ko-oxygen', '산소는 공기의 약 21%를 차지하는 기체이다.'],
        ['en-ohm-law', 'One physical law ties the voltage across a resistor to the current through it.'],
        ['ja-time', '時間は一秒を単位として測る。'],
        ['ja-glass', 'ガラスは砂を溶かして作る。'.normalize('NFD')],
        ['ru-iodine', 'Йод окрашивает крахмал в синий цвет.'.normalize('NFD')],
    ],
};
export const WORDING_QUESTIONS = [
    ['Define osmosis in simple terms', 'en-osmosis', 'en'],
    ['Summarise osmosis briefly', 'en-osmosis', 'en'],
    ['Give me a short example of osmosis', 'en-osmosis', 'en'],
    ['What is the difference between osmosis and diffusion?', 'en-osmosis', 'en'],
    ['The lesson mentioned helicase yesterday and I totally forgot its purpose...', 'en-dna', 'en'],
    ['Leg osmosis kort uit met een voorbeeld', 'en-osmosis', 'nl'],
    ["I missed two lectures because of a dentist appointment, and my friend's notes are impossible to read. The exam is on Monday, so I am trying to catch up tonight with coffee and biscuits. Why does osmosis happen through a membrane?", 'en-osmosis', 'en'],
    ['Which laws tie voltage to current?', 'en-ohm-law', 'en'],
    ['माँ का दूध क्यों ज़रूरी है?', 'hi-mother', 'hi'],
    ['산 과 염 의 차이', 'ko-acid', 'ko'],
    ['산이 뭐예요?', 'ko-acid', 'ko'],
    ['밀도 설명해줘', 'ko-density', 'ko'],
    ['꿀은 뭐예요?', 'ko-honey', 'ko'],
    ['회로 설명해줘', 'ko-circuit', 'ko'],
    ['時間とは何ですか?', 'ja-time', 'ja'],
    ['What are laws?', 'en-ohm-law', 'en'],
    ['Что такое йод?', 'ru-iodine', 'ru'],
    ['ガラスとは何ですか?', 'ja-glass', 'ja'],
    ['I need to revise osmosis before Friday', 'en-osmosis', 'en'],
    ['I missed two lectures because of a dentist appointment, and the notes are impossible to read. Anyway, tell me why osmosis happens through a membrane.', 'en-osmosis', 'en'],
    ['Чем йод окрашивает крахмал?', 'ru-iodine', 'ru'],
    ['Чем йод окрашивает крахмал?'.normalize('NFD'), 'ru-iodine', 'ru'],
];
