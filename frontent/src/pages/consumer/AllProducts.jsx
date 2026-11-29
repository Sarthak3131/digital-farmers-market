import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function AllProducts() {
  return (
    <CatalogLayout
      fixedCategory={null}
      title="Produce Marketplace"
      subtitle="Browse verified farm crops, dairy, and organic staples directly from local producers."
      icon="🌱"
      showCategoryTabs={true}
    />
  );
}
