// @ts-check

/**
 * Flagged sample dataset (12 community pharmacy drugs, source: 'sample').
 * Demonstrates repeated brandCode per brand, refrigerated items, and optional empty fields (4A).
 */
export const SAMPLE_DATASET = [
  { brandCode: 'MED_0001', brandName: 'Actifast', strength: '50 mg', dosageForm: 'Tablets', activeIngredient: 'Diclofenac potassium', drugClass: 'NSAIDs', indication: 'Pain and inflammation', refrigerated: false },
  { brandCode: 'MED_0001', brandName: 'Actifast', strength: '50 mg', dosageForm: 'Sachets', activeIngredient: 'Diclofenac potassium', drugClass: 'NSAIDs', indication: 'Acute pain and migraine', refrigerated: false },
  { brandCode: 'MED_0004', brandName: 'Cataflam', strength: '50 mg', dosageForm: 'Tablets', activeIngredient: 'Diclofenac potassium', drugClass: 'NSAIDs', indication: 'Pain and inflammation', refrigerated: false },
  { brandCode: 'MED_0165', brandName: 'Augmentin', strength: '1 gm', dosageForm: 'Tablets', activeIngredient: 'Amoxicillin + Clavulanic acid', drugClass: 'Penicillin + Beta-lactamase Inhibitor', indication: 'Bacterial infections', refrigerated: false },
  { brandCode: 'MED_0007', brandName: 'Antodine', strength: '40 mg', dosageForm: 'Tablets', activeIngredient: 'Famotidine', drugClass: 'H2 Receptor Antagonist', indication: 'Peptic ulcer and GERD', refrigerated: false },
  { brandCode: 'MED_0066', brandName: 'Daflon', strength: '500 mg', dosageForm: 'Tablets', activeIngredient: 'Diosmin + Hesperidin', drugClass: 'Venotonic', indication: 'Chronic venous insufficiency and hemorrhoids', refrigerated: false },
  { brandCode: 'MED_0080', brandName: 'Doliprane', strength: '1000 mg', dosageForm: 'Tablets', activeIngredient: 'Paracetamol', drugClass: 'Analgesic / Antipyretic', indication: 'Pain and fever', refrigerated: false },
  { brandCode: 'MED_0062', brandName: 'Clopex', strength: '75 mg', dosageForm: 'Tablets', activeIngredient: 'Clopidogrel', drugClass: 'Antiplatelet', indication: 'Prevention of atherothrombotic events', refrigerated: false },
  { brandCode: 'MED_0970', brandName: 'Mixtard 30/70', strength: '100 IU/ml', dosageForm: 'Suspension Vial', activeIngredient: 'Insulin human 30/70', drugClass: 'Premixed Insulin', indication: 'Diabetes mellitus', refrigerated: true },
  { brandCode: 'MED_0975', brandName: 'Lantus SoloStar', strength: '100 IU/ml', dosageForm: 'Prefilled Pen', activeIngredient: 'Insulin glargine', drugClass: 'Long-acting Insulin', indication: 'Diabetes mellitus', refrigerated: true },
  { brandCode: 'MED_0272', brandName: 'Hyfresh', strength: '0.2%', dosageForm: 'Eye Drops', activeIngredient: 'Sodium hyaluronate', drugClass: 'Ocular Lubricant', indication: 'Dry eye relief', refrigerated: false },
  { brandCode: 'MED_1043', brandName: 'BloomVille', strength: undefined, dosageForm: 'Tablets', activeIngredient: 'Multivitamins + minerals', drugClass: undefined, indication: undefined, refrigerated: false }
];
